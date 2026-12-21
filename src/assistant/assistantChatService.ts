// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

import * as crypto from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { LeetCodeNode } from "../explorer/LeetCodeNode";
import { leetCodeChannel } from "../leetCodeChannel";
import { markdownEngine } from "../webview/markdownEngine";
import { assistantConfig } from "./assistantConfig";
import { assistantContextManager } from "./assistantContextManager";
import { ICancellableChatRequest, streamChatCompletion } from "./openAiClient";
import { buildRequestMessages, getModeLabel } from "./promptBuilder";
import { AssistantMode, IAssistantSession, IChatMessage, IOpenAiMessage, IProblemContext } from "./types";

export interface IRenderedChatMessage {
    id: string;
    role: "user" | "assistant";
    rawContent: string;
    html: string;
    reasoningHtml?: string;
    mode?: AssistantMode;
    streaming?: boolean;
    error?: boolean;
}

export interface IContextSummary {
    hasContext: boolean;
    title: string;
    badges: string[];
}

export interface IAssistantViewState {
    sessionKey: string;
    mode: AssistantMode;
    modeLabel: string;
    includeContext: boolean;
    isGenerating: boolean;
    configured: boolean;
    configReason: string;
    modelName: string;
    contextSummary: IContextSummary;
    messages: IRenderedChatMessage[];
}

export interface IStreamUpdateEvent {
    sessionKey: string;
    message: IRenderedChatMessage;
    isGenerating: boolean;
}

class AssistantChatService implements vscode.Disposable {
    private sessions: Map<string, IAssistantSession> = new Map<string, IAssistantSession>();
    private activeSessionKey: string = "general";
    private activeTarget: LeetCodeNode | vscode.Uri | undefined;
    private includeContext: boolean = true;
    private activeRequest: ICancellableChatRequest | undefined;
    private disposables: vscode.Disposable[] = [];

    private onDidChangeStateEmitter: vscode.EventEmitter<void> = new vscode.EventEmitter<void>();
    private onDidChangeContextOnlyEmitter: vscode.EventEmitter<IContextSummary> = new vscode.EventEmitter<IContextSummary>();
    private onDidStreamUpdateEmitter: vscode.EventEmitter<IStreamUpdateEvent> = new vscode.EventEmitter<IStreamUpdateEvent>();

    public get onDidChangeState(): vscode.Event<void> {
        return this.onDidChangeStateEmitter.event;
    }

    public get onDidChangeContextOnly(): vscode.Event<IContextSummary> {
        return this.onDidChangeContextOnlyEmitter.event;
    }

    public get onDidStreamUpdate(): vscode.Event<IStreamUpdateEvent> {
        return this.onDidStreamUpdateEmitter.event;
    }

    public constructor() {
        this.disposables.push(
            assistantContextManager.onDidChangeContext(() => {
                if (this.activeRequest) {
                    return;
                }
                this.activeTarget = undefined;
                this.handleContextChange();
            }),
            vscode.workspace.onDidChangeConfiguration((event: vscode.ConfigurationChangeEvent) => {
                if (event.affectsConfiguration("leetcode.assistant") && !this.activeRequest) {
                    this.onDidChangeStateEmitter.fire();
                }
            }),
        );
    }

    public setTarget(target?: LeetCodeNode | vscode.Uri): void {
        if (target) {
            this.activeTarget = target;
        }
    }

    public async setMode(mode: AssistantMode): Promise<void> {
        const session: IAssistantSession = await this.getOrCreateCurrentSession();
        session.mode = mode;
        this.onDidChangeStateEmitter.fire();
    }

    public setIncludeContext(include: boolean): void {
        this.includeContext = Boolean(include);
        this.onDidChangeStateEmitter.fire();
    }

    public async clearCurrentSession(): Promise<void> {
        this.cancelActiveRequest();
        const session: IAssistantSession = await this.getOrCreateCurrentSession();
        session.messages = [];
        this.onDidChangeStateEmitter.fire();
    }

    public async configureAssistant(): Promise<boolean> {
        const updated: boolean = await assistantConfig.configureInteractive();
        if (updated) {
            this.onDidChangeStateEmitter.fire();
        }
        return updated;
    }

    public cancelActiveRequest(): void {
        if (this.activeRequest) {
            this.activeRequest.cancel();
            this.activeRequest = undefined;
        }
    }

    public async getStateSnapshot(isGeneratingOverride?: boolean): Promise<IAssistantViewState> {
        const ctx: IProblemContext = await assistantContextManager.collectContext(this.activeTarget, false);
        const session: IAssistantSession = await this.getOrCreateCurrentSession(ctx);
        const readiness = await assistantConfig.isReady();
        const generating: boolean = typeof isGeneratingOverride === "boolean"
            ? isGeneratingOverride
            : Boolean(this.activeRequest);

        const renderedMessages: IRenderedChatMessage[] = session.messages.map((msg: IChatMessage, idx: number) => {
            const isLastStreaming: boolean = generating && idx === session.messages.length - 1 && msg.role === "assistant";
            return this.toRenderPayload(msg, isLastStreaming, Boolean(msg.isError));
        });

        return {
            sessionKey: this.activeSessionKey,
            mode: session.mode,
            modeLabel: getModeLabel(session.mode),
            includeContext: this.includeContext,
            isGenerating: generating,
            configured: readiness.ready,
            configReason: readiness.reason || "",
            modelName: readiness.config.model || "Not configured",
            contextSummary: this.buildContextSummary(ctx),
            messages: renderedMessages,
        };
    }

    public async sendUserMessage(userText: string, overrideMode?: AssistantMode): Promise<void> {
        const trimmed: string = (userText || "").trim();
        if (!trimmed) {
            return;
        }

        const readiness = await assistantConfig.isReady();
        if (!readiness.ready) {
            const choice: string | undefined = await vscode.window.showWarningMessage(
                `AI Assistant is not configured yet: ${readiness.reason}`,
                "Configure Now",
            );
            if (choice === "Configure Now") {
                const ok: boolean = await assistantConfig.configureInteractive();
                if (!ok) {
                    this.onDidChangeStateEmitter.fire();
                    return;
                }
            } else {
                this.onDidChangeStateEmitter.fire();
                return;
            }
        }

        const latestReadiness = await assistantConfig.isReady();
        if (!latestReadiness.ready) {
            this.onDidChangeStateEmitter.fire();
            return;
        }

        if (this.activeRequest) {
            this.cancelActiveRequest();
        }

        const problemContext: IProblemContext = this.includeContext
            ? await assistantContextManager.collectContext(this.activeTarget, true)
            : {};

        const session: IAssistantSession = await this.getOrCreateCurrentSession(problemContext);
        if (overrideMode) {
            session.mode = overrideMode;
        }
        const mode: AssistantMode = session.mode;

        const userMsg: IChatMessage = {
            id: this.createId(),
            role: "user",
            content: trimmed,
            mode,
            timestamp: Date.now(),
        };
        session.messages.push(userMsg);

        const assistantMsg: IChatMessage = {
            id: this.createId(),
            role: "assistant",
            content: "",
            reasoning: "",
            mode,
            timestamp: Date.now(),
        };
        session.messages.push(assistantMsg);

        const requestMessages: IOpenAiMessage[] = buildRequestMessages(
            mode,
            problemContext,
            session.messages.slice(0, session.messages.length - 1),
            latestReadiness.config.maxHistoryMessages,
            latestReadiness.config.systemPromptExtra,
        );

        let throttleTimer: NodeJS.Timeout | undefined;
        const scheduleStreamRender: () => void = (): void => {
            if (throttleTimer) {
                return;
            }
            throttleTimer = setTimeout(() => {
                throttleTimer = undefined;
                this.onDidStreamUpdateEmitter.fire({
                    sessionKey: session.sessionKey,
                    message: this.toRenderPayload(assistantMsg, true, false),
                    isGenerating: true,
                });
            }, 80);
        };

        const req: ICancellableChatRequest = streamChatCompletion({
            baseUrl: latestReadiness.config.baseUrl,
            apiKey: latestReadiness.config.apiKey,
            model: latestReadiness.config.model,
            messages: requestMessages,
            temperature: latestReadiness.config.temperature,
            timeoutMs: latestReadiness.config.timeoutMs,
            callbacks: {
                onDelta: (contentDelta: string, reasoningDelta?: string) => {
                    if (contentDelta) {
                        assistantMsg.content += contentDelta;
                    }
                    if (reasoningDelta) {
                        assistantMsg.reasoning = (assistantMsg.reasoning || "") + reasoningDelta;
                    }
                    scheduleStreamRender();
                },
            },
        });
        this.activeRequest = req;
        this.onDidChangeStateEmitter.fire();

        try {
            const result = await req.promise;
            if (throttleTimer) {
                clearTimeout(throttleTimer);
                throttleTimer = undefined;
            }
            if (result.aborted) {
                if (!assistantMsg.content.trim()) {
                    assistantMsg.content = "(Generation stopped)";
                } else {
                    assistantMsg.content += "\n\n*(Generation stopped)*";
                }
            } else if (!assistantMsg.content.trim() && !result.content.trim()) {
                assistantMsg.content = "The model returned an empty response. Please try again or verify your configuration.";
            }
        } catch (error) {
            if (throttleTimer) {
                clearTimeout(throttleTimer);
                throttleTimer = undefined;
            }
            const errMsg: string = error instanceof Error ? error.message : String(error);
            leetCodeChannel.appendLine(`[Assistant] Error: ${errMsg}`);
            assistantMsg.content = `Request failed: ${errMsg}`;
            assistantMsg.isError = true;
        } finally {
            if (this.activeRequest === req) {
                this.activeRequest = undefined;
            }
            this.onDidChangeStateEmitter.fire();
        }
    }

    public async copyCode(code: string): Promise<void> {
        await vscode.env.clipboard.writeText(code);
        vscode.window.setStatusBarMessage("Code copied to clipboard", 2000);
    }

    public async insertCodeIntoEditor(code: string): Promise<void> {
        let editor: vscode.TextEditor | undefined = assistantContextManager.getTrackedEditor();
        if (!editor) {
            vscode.window.showWarningMessage("Open a solution file first to insert code into the editor.");
            return;
        }
        editor = await vscode.window.showTextDocument(editor.document, editor.viewColumn || vscode.ViewColumn.Two);
        await editor.edit((editBuilder: vscode.TextEditorEdit) => {
            editBuilder.replace(editor!.selection, code);
        });
    }

    public dispose(): void {
        this.cancelActiveRequest();
        for (const d of this.disposables) {
            d.dispose();
        }
        this.disposables = [];
        this.onDidChangeStateEmitter.dispose();
        this.onDidChangeContextOnlyEmitter.dispose();
        this.onDidStreamUpdateEmitter.dispose();
    }

    private async handleContextChange(): Promise<void> {
        const ctx: IProblemContext = await assistantContextManager.collectContext(this.activeTarget, false);
        const nextSessionKey: string = assistantContextManager.getSessionKey(ctx);
        if (nextSessionKey !== this.activeSessionKey) {
            this.onDidChangeStateEmitter.fire();
        } else {
            this.onDidChangeContextOnlyEmitter.fire(this.buildContextSummary(ctx));
        }
    }

    private async getOrCreateCurrentSession(preCollectedContext?: IProblemContext): Promise<IAssistantSession> {
        const ctx: IProblemContext = preCollectedContext || await assistantContextManager.collectContext(this.activeTarget, false);
        const sessionKey: string = assistantContextManager.getSessionKey(ctx);
        this.activeSessionKey = sessionKey;

        let session: IAssistantSession | undefined = this.sessions.get(sessionKey);
        if (!session) {
            const cfg = await assistantConfig.getConfig();
            session = {
                sessionKey,
                mode: cfg.defaultMode,
                messages: [],
            };
            this.sessions.set(sessionKey, session);
        }
        return session;
    }

    private buildContextSummary(ctx: IProblemContext): IContextSummary {
        const badges: string[] = [];
        let title: string = "No active problem file (General Q&A)";
        let hasContext: boolean = false;

        if (ctx.problemId && ctx.problemName) {
            title = `#${ctx.problemId} ${ctx.problemName}`;
            hasContext = true;
        } else if (ctx.problemId) {
            title = `Problem #${ctx.problemId}`;
            hasContext = true;
        } else if (ctx.filePath) {
            title = path.basename(ctx.filePath);
            hasContext = true;
        }

        if (ctx.difficulty) {
            badges.push(ctx.difficulty);
        }
        if (ctx.language) {
            badges.push(ctx.language);
        }
        if (ctx.selectedCode) {
            const selectedLines: number = ctx.selectedCode.split(/\r?\n/).length;
            badges.push(`${selectedLines} lines selected`);
        }
        if (ctx.latestTestResult) {
            badges.push("Latest result attached");
        }

        return { hasContext, title, badges };
    }

    private toRenderPayload(msg: IChatMessage, streaming: boolean, isError: boolean): IRenderedChatMessage {
        if (msg.role === "user") {
            return {
                id: msg.id,
                role: "user",
                rawContent: msg.content,
                html: "",
                mode: msg.mode,
                streaming: false,
                error: false,
            };
        }
        const safeHtml: string = msg.content ? markdownEngine.render(msg.content) : "";
        const reasoningHtml: string | undefined = msg.reasoning && msg.reasoning.trim()
            ? markdownEngine.render(msg.reasoning)
            : undefined;
        return {
            id: msg.id,
            role: "assistant",
            rawContent: msg.content,
            html: safeHtml,
            reasoningHtml,
            mode: msg.mode,
            streaming,
            error: isError,
        };
    }

    private createId(): string {
        return crypto.randomBytes(6).toString("hex");
    }
}

export const assistantChatService: AssistantChatService = new AssistantChatService();
