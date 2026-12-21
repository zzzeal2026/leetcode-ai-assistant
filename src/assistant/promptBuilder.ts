// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

import { AssistantMode, IChatMessage, IOpenAiMessage, IProblemContext } from "./types";

const MAX_DESCRIPTION_CHARS: number = 4000;
const MAX_CODE_CHARS: number = 6000;
const MAX_SELECTED_CODE_CHARS: number = 2000;
const MAX_TEST_RESULT_CHARS: number = 2500;

export interface IParsedLeetCodeHeader {
    id?: string;
    lang?: string;
}

export function parseLeetCodeHeader(content: string): IParsedLeetCodeHeader {
    const match: RegExpMatchArray | null = content.match(/@lc\s+app=.*?\bid=([^\s]+)\s+lang=([^\s*]+)/);
    if (!match) {
        return {};
    }
    return {
        id: match[1],
        lang: match[2],
    };
}

export function stripHtmlToText(raw: string): string {
    if (!raw) {
        return "";
    }
    let text: string = raw
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|h[1-6]|pre|tr)>/gi, "\n")
        .replace(/<li[^>]*>/gi, "- ")
        .replace(/<sup[^>]*>(.*?)<\/sup>/gi, "^$1")
        .replace(/<sub[^>]*>(.*?)<\/sub>/gi, "_$1")
        .replace(/<[^>]+>/g, "");

    text = decodeBasicHtmlEntities(text);
    text = text
        .replace(/\r\n/g, "\n")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

    return text;
}

export function extractDescriptionBody(descString: string): string {
    if (!descString) {
        return "";
    }
    const lines: string[] = descString.replace(/\r\n/g, "\n").split("\n");
    // Standard vsc-leetcode-cli `show <id> -x` outputs metadata header in first ~16 lines.
    if (lines.length > 16 && lines[2] && lines[2].indexOf("http") === 0) {
        const body: string = lines.slice(16).join("\n");
        return stripHtmlToText(body);
    }
    return stripHtmlToText(descString);
}

export function extractCommentDescription(fileContent: string): string | undefined {
    const startIdx: number = fileContent.indexOf("@lc code=start");
    if (startIdx <= 0) {
        return undefined;
    }
    const prefix: string = fileContent.slice(0, startIdx);
    const cleanedLines: string[] = [];
    for (const line of prefix.replace(/\r\n/g, "\n").split("\n")) {
        const trimmed: string = line
            .replace(/^\s*(\/\*\*|\*\/|\*|\/\/|#|--)\s?/, "")
            .trim();
        if (!trimmed || trimmed.indexOf("@lc ") === 0) {
            continue;
        }
        cleanedLines.push(trimmed);
    }
    const combined: string = cleanedLines.join("\n").trim();
    return combined.length >= 20 ? combined : undefined;
}

export function truncateText(text: string, maxChars: number): string {
    if (text.length <= maxChars) {
        return text;
    }
    return `${text.slice(0, maxChars)}\n... (truncated due to length)`;
}

export function buildSystemPrompt(mode: AssistantMode, context: IProblemContext, extraPrompt?: string): string {
    const sections: string[] = [];

    sections.push(
        "You are an algorithmic coding assistant integrated into VS Code for solving LeetCode problems.",
        "Respond in clear, concise, well-structured English.",
    );

    sections.push(getModeInstruction(mode));

    const contextBlock: string = formatContextBlock(context);
    if (contextBlock) {
        sections.push("## Current Problem Context\n" + contextBlock);
    } else {
        sections.push("No active LeetCode problem file was detected. Answer the user's question directly as an algorithms coach.");
    }

    if (extraPrompt && extraPrompt.trim()) {
        sections.push("## Custom User Instructions\n" + extraPrompt.trim());
    }

    return sections.join("\n\n");
}

export function buildRequestMessages(
    mode: AssistantMode,
    context: IProblemContext,
    history: IChatMessage[],
    maxHistoryMessages: number,
    extraPrompt?: string,
): IOpenAiMessage[] {
    const systemMessage: IOpenAiMessage = {
        role: "system",
        content: buildSystemPrompt(mode, context, extraPrompt),
    };

    const limit: number = Math.max(2, Math.floor(maxHistoryMessages));
    const filtered: IChatMessage[] = history.filter(
        (msg: IChatMessage) => (msg.role === "user" || msg.role === "assistant") && !msg.isError,
    );
    const sliced: IChatMessage[] = filtered.length > limit ? filtered.slice(filtered.length - limit) : filtered;

    const result: IOpenAiMessage[] = [systemMessage];
    for (const msg of sliced) {
        if (msg.content && msg.content.trim()) {
            result.push({
                role: msg.role,
                content: msg.content,
            });
        }
    }
    return result;
}

export function getModeLabel(mode: AssistantMode): string {
    switch (mode) {
        case "debug":
            return "Debug";
        case "explain":
            return "Explain";
        case "hint":
        default:
            return "Hint";
    }
}

function getModeInstruction(mode: AssistantMode): string {
    switch (mode) {
        case "debug":
            return [
                "## Current Mode: Debug",
                "- Inspect the user's current code, selected snippet (if any), and latest test/submission output to pinpoint the root cause.",
                "- Identify exact bugs, edge cases (empty inputs, duplicates, overflow, off-by-one, infinite loops), or time/space bottlenecks (TLE/MLE).",
                "- Whenever helpful, walk through a small counterexample (Input -> Current Output -> Expected Output).",
                "- Provide a targeted, minimal fix with corrected key lines rather than rewriting unrelated code.",
            ].join("\n");
        case "explain":
            return [
                "## Current Mode: Explain",
                "- Clearly walk through the intuition from a brute-force baseline to the optimal approach and its core invariant.",
                "- State time and space complexity explicitly and call out tricky edge cases.",
                "- Provide a clean, complete reference solution in the user's current programming language (default to Python 3 if unspecified) with concise comments.",
            ].join("\n");
        case "hint":
        default:
            return [
                "## Current Mode: Hint (Spoiler-Free Coach)",
                "- **Do NOT provide a complete ready-to-submit solution by default.** Preserve the user's thinking process.",
                "- Based on the user's existing code (if any) and question, give only the **1-2 most actionable next-step clues** (e.g., problem reformulation, data structure choice, state definition, or the bottleneck in a brute-force idea).",
                "- End each reply with one short guiding question to nudge the user forward.",
                "- Only increase hint granularity (e.g., pseudocode or a partial skeleton) if the user explicitly asks in a follow-up. If they still want the full answer, gently remind them they can switch to **Explain** mode.",
            ].join("\n");
    }
}

function formatContextBlock(context: IProblemContext): string {
    const parts: string[] = [];

    const metaItems: string[] = [];
    if (context.problemId) {
        metaItems.push(`Problem ID: #${context.problemId}`);
    }
    if (context.problemName) {
        metaItems.push(`Title: ${context.problemName}`);
    }
    if (context.difficulty) {
        metaItems.push(`Difficulty: ${context.difficulty}`);
    }
    if (context.tags && context.tags.length > 0) {
        metaItems.push(`Tags: ${context.tags.join(", ")}`);
    }
    if (context.language) {
        metaItems.push(`Language: ${context.language}`);
    }
    if (metaItems.length > 0) {
        parts.push("### Metadata\n" + metaItems.join(" | "));
    }

    if (context.description && context.description.trim()) {
        parts.push("### Problem Description\n" + truncateText(context.description.trim(), MAX_DESCRIPTION_CHARS));
    }

    const fenceLang: string = context.language || "";
    if (context.selectedCode && context.selectedCode.trim()) {
        parts.push(
            "### Selected Code Snippet\n```" + fenceLang + "\n" +
            truncateText(context.selectedCode, MAX_SELECTED_CODE_CHARS) +
            "\n```",
        );
    }

    if (context.code && context.code.trim()) {
        parts.push(
            "### Current Editor Code\n```" + fenceLang + "\n" +
            truncateText(context.code, MAX_CODE_CHARS) +
            "\n```",
        );
    }

    if (context.latestTestResult && context.latestTestResult.trim()) {
        parts.push(
            "### Latest Test / Submission Result\n```\n" +
            truncateText(context.latestTestResult.trim(), MAX_TEST_RESULT_CHARS) +
            "\n```",
        );
    }

    return parts.join("\n\n");
}

function decodeBasicHtmlEntities(text: string): string {
    return text
        .replace(/&nbsp;/gi, " ")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&#x27;/gi, "'")
        .replace(/&le;/gi, "<=")
        .replace(/&ge;/gi, ">=")
        .replace(/&times;/gi, "*")
        .replace(/&minus;/gi, "-");
}
