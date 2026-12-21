// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

import axios, { AxiosResponse, CancelTokenSource } from "axios";
import { Readable } from "stream";
import { StringDecoder } from "string_decoder";
import { IChatCompletionResult, IOpenAiMessage, IOpenAiStreamCallbacks } from "./types";

export interface IStreamChatOptions {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: IOpenAiMessage[];
    temperature: number;
    timeoutMs: number;
    callbacks?: IOpenAiStreamCallbacks;
}

export interface ICancellableChatRequest {
    promise: Promise<IChatCompletionResult>;
    cancel: () => void;
}

export function isLocalEndpoint(baseUrl: string): boolean {
    const trimmed: string = (baseUrl || "").trim().toLowerCase();
    return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/.test(trimmed);
}

export function normalizeChatCompletionsUrl(baseUrl: string): string {
    const trimmed: string = (baseUrl || "").trim().replace(/\/+$/, "");
    if (!trimmed) {
        throw new Error("API Base URL is not configured. Click 'Configure' to set up your model provider.");
    }
    if (/\/chat\/completions$/i.test(trimmed)) {
        return trimmed;
    }
    return `${trimmed}/chat/completions`;
}

export function parseSseChunk(
    buffer: string,
    onDelta: (contentDelta: string, reasoningDelta?: string) => void,
): { remaining: string; done: boolean } {
    const normalized: string = buffer.replace(/\r\n/g, "\n");
    const lines: string[] = normalized.split("\n");
    const remaining: string = lines.pop() || "";
    let done: boolean = false;

    for (const rawLine of lines) {
        const line: string = rawLine.trim();
        if (!line || line.indexOf(":") === 0) {
            continue;
        }
        if (line.indexOf("data:") !== 0) {
            continue;
        }
        const payload: string = line.slice(5).trim();
        if (!payload) {
            continue;
        }
        if (payload === "[DONE]") {
            done = true;
            break;
        }
        try {
            const parsed: any = JSON.parse(payload);
            const choice: any = parsed && parsed.choices && parsed.choices[0];
            if (!choice) {
                continue;
            }
            const delta: any = choice.delta || choice.message;
            if (!delta) {
                continue;
            }
            const contentDelta: string = typeof delta.content === "string" ? delta.content : "";
            const reasoningDelta: string = typeof delta.reasoning_content === "string" ? delta.reasoning_content : "";
            if (contentDelta || reasoningDelta) {
                onDelta(contentDelta, reasoningDelta || undefined);
            }
        } catch (_err) {
            // Ignore malformed SSE JSON fragments from non-standard proxies.
        }
    }

    return { remaining, done };
}

export function extractApiErrorMessage(status: number | undefined, rawBody: string, fallback: string): string {
    let detail: string = "";
    if (rawBody && rawBody.trim()) {
        try {
            const parsed: any = JSON.parse(rawBody);
            if (parsed && parsed.error && typeof parsed.error.message === "string") {
                detail = parsed.error.message;
            } else if (parsed && typeof parsed.message === "string") {
                detail = parsed.message;
            } else {
                detail = rawBody.trim().slice(0, 300);
            }
        } catch (_err) {
            detail = rawBody.trim().slice(0, 300);
        }
    }

    if (status === 401) {
        return `Authentication failed (401): check that your API key is valid and active.${detail ? ` Details: ${detail}` : ""}`;
    }
    if (status === 404) {
        return `Endpoint or model not found (404): verify your Base URL and Model name.${detail ? ` Details: ${detail}` : ""}`;
    }
    if (status === 429) {
        return `Rate limit or quota exceeded (429): please retry later or check your account billing.${detail ? ` Details: ${detail}` : ""}`;
    }
    if (status && status >= 400) {
        return `Model API returned HTTP ${status}: ${detail || fallback}`;
    }
    return detail || fallback;
}

export function streamChatCompletion(options: IStreamChatOptions): ICancellableChatRequest {
    const cancelSource: CancelTokenSource = axios.CancelToken.source();
    let activeStream: Readable | undefined;
    let aborted: boolean = false;

    const cancel: () => void = (): void => {
        aborted = true;
        cancelSource.cancel("Request aborted by user.");
        if (activeStream && typeof activeStream.destroy === "function") {
            activeStream.destroy();
        }
    };

    const promise: Promise<IChatCompletionResult> = (async (): Promise<IChatCompletionResult> => {
        const url: string = normalizeChatCompletionsUrl(options.baseUrl);
        const headers: { [key: string]: string } = {
            "Content-Type": "application/json",
            "Accept": "text/event-stream, application/json",
        };
        if (options.apiKey && options.apiKey.trim()) {
            headers["Authorization"] = `Bearer ${options.apiKey.trim()}`;
        }

        const requestBody: any = {
            model: options.model,
            messages: options.messages,
            temperature: options.temperature,
            stream: true,
        };

        let response: AxiosResponse<Readable>;
        try {
            response = await axios.post<Readable>(url, requestBody, {
                headers,
                responseType: "stream",
                timeout: options.timeoutMs,
                cancelToken: cancelSource.token,
                validateStatus: (): boolean => true,
            });
        } catch (error) {
            if (aborted || axios.isCancel(error)) {
                return { content: "", reasoning: "", aborted: true };
            }
            throw formatNetworkError(error, url);
        }

        const stream: Readable = response.data;
        activeStream = stream;

        if (response.status < 200 || response.status >= 300) {
            const rawErrorBody: string = await readStreamToString(stream);
            throw new Error(extractApiErrorMessage(response.status, rawErrorBody, response.statusText || "HTTP Error"));
        }

        const contentTypeHeader: string = String(
            (response.headers && (response.headers["content-type"] || response.headers["Content-Type"])) || "",
        ).toLowerCase();

        // Some OpenAI-compatible gateways ignore stream:true and return a single application/json payload.
        if (contentTypeHeader.indexOf("application/json") >= 0) {
            const rawJson: string = await readStreamToString(stream);
            return parseNonStreamResponse(rawJson, options.callbacks);
        }

        return await consumeSseStream(stream, () => aborted, options.callbacks);
    })();

    return { promise, cancel };
}

function parseNonStreamResponse(rawJson: string, callbacks?: IOpenAiStreamCallbacks): IChatCompletionResult {
    let parsed: any;
    try {
        parsed = JSON.parse(rawJson);
    } catch (_err) {
        throw new Error(`Received invalid JSON from model API: ${rawJson.slice(0, 200)}`);
    }
    if (parsed && parsed.error) {
        throw new Error(extractApiErrorMessage(undefined, rawJson, "Model API returned an error"));
    }
    const message: any = parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].message;
    const content: string = (message && typeof message.content === "string") ? message.content : "";
    const reasoning: string = (message && typeof message.reasoning_content === "string") ? message.reasoning_content : "";
    if (callbacks && callbacks.onDelta && (content || reasoning)) {
        callbacks.onDelta(content, reasoning || undefined);
    }
    return { content, reasoning, aborted: false };
}

function consumeSseStream(
    stream: Readable,
    isAborted: () => boolean,
    callbacks?: IOpenAiStreamCallbacks,
): Promise<IChatCompletionResult> {
    return new Promise<IChatCompletionResult>((resolve: (value: IChatCompletionResult) => void, reject: (reason?: any) => void) => {
        const decoder: StringDecoder = new StringDecoder("utf8");
        let buffer: string = "";
        let fullContent: string = "";
        let fullReasoning: string = "";
        let settled: boolean = false;

        const handleDelta: (contentDelta: string, reasoningDelta?: string) => void = (
            contentDelta: string,
            reasoningDelta?: string,
        ): void => {
            if (contentDelta) {
                fullContent += contentDelta;
            }
            if (reasoningDelta) {
                fullReasoning += reasoningDelta;
            }
            if (callbacks && callbacks.onDelta) {
                callbacks.onDelta(contentDelta, reasoningDelta);
            }
        };

        const finish: (wasAborted: boolean) => void = (wasAborted: boolean): void => {
            if (settled) {
                return;
            }
            settled = true;
            const tail: string = decoder.end();
            if (tail) {
                buffer += tail;
            }
            if (buffer.trim()) {
                parseSseChunk(`${buffer}\n`, handleDelta);
            }
            resolve({
                content: fullContent,
                reasoning: fullReasoning,
                aborted: wasAborted,
            });
        };

        stream.on("data", (chunk: Buffer | string) => {
            if (isAborted()) {
                return;
            }
            const textChunk: string = typeof chunk === "string" ? chunk : decoder.write(chunk);
            buffer += textChunk;
            const result: { remaining: string; done: boolean } = parseSseChunk(buffer, handleDelta);
            buffer = result.remaining;
            if (result.done) {
                finish(false);
            }
        });

        stream.on("end", () => {
            finish(isAborted());
        });

        stream.on("close", () => {
            if (isAborted()) {
                finish(true);
            }
        });

        stream.on("error", (err: Error) => {
            if (isAborted()) {
                finish(true);
                return;
            }
            if (!settled) {
                settled = true;
                reject(err);
            }
        });
    });
}

function readStreamToString(stream: Readable): Promise<string> {
    return new Promise<string>((resolve: (value: string) => void, reject: (reason?: any) => void) => {
        const decoder: StringDecoder = new StringDecoder("utf8");
        let result: string = "";
        stream.on("data", (chunk: Buffer | string) => {
            result += typeof chunk === "string" ? chunk : decoder.write(chunk);
        });
        stream.on("end", () => {
            result += decoder.end();
            resolve(result);
        });
        stream.on("error", (err: Error) => reject(err));
    });
}

function formatNetworkError(error: any, url: string): Error {
    const code: string = (error && error.code) ? String(error.code) : "";
    if (code === "ECONNABORTED" || code === "ETIMEDOUT") {
        return new Error(`Request timed out while waiting for ${url}. Check your network or increase leetcode.assistant.timeoutMs.`);
    }
    if (code === "ECONNREFUSED") {
        return new Error(`Connection refused (${url}). If using local Ollama or a local proxy, make sure the service is running.`);
    }
    if (code === "ENOTFOUND") {
        return new Error(`Host not found (${url}). Check your Base URL spelling and internet connection.`);
    }
    const message: string = (error && error.message) ? String(error.message) : String(error);
    return new Error(`Model API request failed: ${message}`);
}
