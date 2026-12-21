// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

import * as crypto from "crypto";
import * as vscode from "vscode";
import { assistantChatService, IContextSummary, IStreamUpdateEvent } from "../assistant/assistantChatService";
import { assistantContextManager } from "../assistant/assistantContextManager";
import { AssistantMode } from "../assistant/types";
import { IParsedProblemDescription, IParsedSubmissionResult, parseProblemDescription, parseSubmissionResult } from "../assistant/workbenchParsers";
import { getLeetCodeEndpoint } from "../commands/plugin";
import { explorerNodeManager } from "../explorer/explorerNodeManager";
import { LeetCodeNode } from "../explorer/LeetCodeNode";
import { leetCodeExecutor } from "../leetCodeExecutor";
import { Endpoint, IProblem } from "../shared";
import * as settingUtils from "../utils/settingUtils";
import { markdownEngine } from "./markdownEngine";

export type WorkbenchTab = "problem" | "assistant" | "result";

export interface IOpenWorkbenchAssistantOptions {
    target?: LeetCodeNode | vscode.Uri;
    mode?: AssistantMode;
    prompt?: string;
    autoSend?: boolean;
    preserveFocus?: boolean;
}

interface IWorkbenchInboundMessage {
    command: string;
    tab?: WorkbenchTab;
    text?: string;
    mode?: AssistantMode;
    includeContext?: boolean;
    code?: string;
}

interface IRenderedProblemPayload {
    id: string;
    title: string;
    url: string;
    category: string;
    difficulty: string;
    likes: string;
    dislikes: string;
    tagsHtml: string;
    companiesHtml: string;
    bodyHtml: string;
    linksHtml: string;
}

interface IRenderedResultPayload {
    statusTitle: string;
    isAccepted: boolean;
    messages: string[];
    sections: Array<{ title: string; content: string }>;
}

class LeetCodeWorkbenchProvider implements vscode.Disposable {
    public static readonly viewType: string = "leetcode.workbench";

    private panel: vscode.WebviewPanel | undefined;
    private webviewReady: boolean = false;
    private activeTab: WorkbenchTab = "problem";
    private currentNode: IProblem | undefined;
    private currentProblem: IParsedProblemDescription | undefined;
    private currentResult: IParsedSubmissionResult | undefined;
    private hasUnreadResult: boolean = false;
    private pendingPrompt: { text: string; mode?: AssistantMode; autoSend?: boolean } | undefined;
    private disposables: vscode.Disposable[] = [];
    private panelListeners: vscode.Disposable[] = [];

    public constructor() {
        this.disposables.push(
            assistantChatService.onDidChangeState(async () => {
                if (this.panel && this.webviewReady) {
                    await this.syncProblemFromActiveContext(undefined, false);
                    await this.pushFullState();
                }
            }),
            assistantChatService.onDidChangeContextOnly((summary: IContextSummary) => {
                if (this.panel && this.webviewReady) {
                    this.panel.webview.postMessage({
                        command: "contextUpdate",
                        contextSummary: summary,
                    });
                }
            }),
            assistantChatService.onDidStreamUpdate((evt: IStreamUpdateEvent) => {
                if (this.panel && this.webviewReady) {
                    this.panel.webview.postMessage({
                        command: "streamUpdate",
                        message: evt.message,
                        isGenerating: evt.isGenerating,
                    });
                }
            }),
        );
    }

    public isOpen(): boolean {
        return Boolean(this.panel);
    }

    public showProblem(
        descString: string,
        node: IProblem,
        tab: WorkbenchTab = "problem",
        preserveFocus: boolean = false,
    ): void {
        if (this.currentNode && this.currentNode.id !== node.id) {
            this.currentResult = undefined;
        }
        this.currentNode = node;
        this.currentProblem = parseProblemDescription(descString, node);
        this.activeTab = tab;
        assistantContextManager.recordProblemDescription(node, descString);
        this.ensurePanel(preserveFocus);
        this.updatePanelTitle();
        if (this.webviewReady) {
            this.pushFullState();
        }
    }

    public showSubmissionResult(resultString: string, filePath?: string): void {
        assistantContextManager.recordSubmissionResult(resultString, filePath);
        this.currentResult = parseSubmissionResult(resultString);
        this.activeTab = "result";
        this.hasUnreadResult = false;
        this.ensurePanel(true);
        this.updatePanelTitle();
        if (this.webviewReady) {
            this.pushFullState();
        }
    }

    public async openAssistantTab(options?: IOpenWorkbenchAssistantOptions): Promise<void> {
        if (options && options.target) {
            assistantChatService.setTarget(options.target);
        }
        if (options && options.mode) {
            await assistantChatService.setMode(options.mode);
        }
        this.activeTab = "assistant";
        await this.syncProblemFromActiveContext(options && options.target, true);

        if (options && options.prompt) {
            this.pendingPrompt = {
                text: options.prompt,
                mode: options.mode,
                autoSend: options.autoSend,
            };
        }

        this.ensurePanel(Boolean(options && options.preserveFocus));
        this.updatePanelTitle();

        if (this.webviewReady) {
            await this.pushFullState();
            await this.consumePendingPrompt();
        }
    }

    public dispose(): void {
        if (this.panel) {
            this.panel.dispose();
        }
        for (const d of this.disposables) {
            d.dispose();
        }
        this.disposables = [];
    }

    private ensurePanel(preserveFocus: boolean): void {
        const title: string = this.computePanelTitle();
        if (!this.panel) {
            this.webviewReady = false;
            this.panel = vscode.window.createWebviewPanel(
                LeetCodeWorkbenchProvider.viewType,
                title,
                { viewColumn: vscode.ViewColumn.One, preserveFocus },
                {
                    enableScripts: true,
                    enableCommandUris: true,
                    enableFindWidget: true,
                    retainContextWhenHidden: true,
                    localResourceRoots: markdownEngine.localResourceRoots,
                },
            );
            this.panel.onDidDispose(this.onDidDisposePanel, this, this.panelListeners);
            this.panel.webview.onDidReceiveMessage(this.handleMessage, this, this.panelListeners);
            this.panel.webview.html = this.buildWebviewHtml();
        } else {
            this.panel.title = title;
            this.panel.reveal(vscode.ViewColumn.One, preserveFocus);
        }
    }

    private onDidDisposePanel(): void {
        this.panel = undefined;
        this.webviewReady = false;
        for (const d of this.panelListeners) {
            d.dispose();
        }
        this.panelListeners = [];
    }

    private computePanelTitle(): string {
        if (this.currentNode && this.currentNode.id && this.currentNode.name) {
            return `#${this.currentNode.id} ${this.currentNode.name}`;
        }
        return "LeetCode Workbench";
    }

    private updatePanelTitle(): void {
        if (this.panel) {
            this.panel.title = this.computePanelTitle();
        }
    }

    private async syncProblemFromActiveContext(target?: LeetCodeNode | vscode.Uri, allowFetch: boolean = false): Promise<void> {
        const ctx = await assistantContextManager.collectContext(target, false);
        if (!ctx.problemId) {
            return;
        }
        if (this.currentNode && this.currentNode.id === ctx.problemId && this.currentProblem) {
            return;
        }
        const cached = assistantContextManager.getCachedRawDescription(ctx.problemId);
        if (cached && cached.node) {
            if (this.currentNode && this.currentNode.id !== cached.node.id) {
                this.currentResult = undefined;
            }
            this.currentNode = cached.node;
            this.currentProblem = parseProblemDescription(cached.rawDescString, cached.node);
            this.updatePanelTitle();
            return;
        }
        if (!allowFetch) {
            return;
        }
        const node: IProblem | undefined = (target instanceof LeetCodeNode ? target : undefined)
            || explorerNodeManager.getNodeById(ctx.problemId);
        if (!node) {
            return;
        }
        try {
            const needTranslation: boolean = settingUtils.shouldUseEndpointTranslation();
            const descString: string = await leetCodeExecutor.getDescription(node.id, needTranslation);
            if (this.currentNode && this.currentNode.id !== node.id) {
                this.currentResult = undefined;
            }
            assistantContextManager.recordProblemDescription(node, descString);
            this.currentNode = node;
            this.currentProblem = parseProblemDescription(descString, node);
            this.updatePanelTitle();
        } catch (_err) {
            // Keep assistant usable even when problem description fetch fails offline.
        }
    }

    private async handleMessage(message: IWorkbenchInboundMessage): Promise<void> {
        if (!message || !message.command) {
            return;
        }
        switch (message.command) {
            case "ready": {
                this.webviewReady = true;
                await this.pushFullState();
                await this.consumePendingPrompt();
                break;
            }
            case "switchTab": {
                if (message.tab === "problem" || message.tab === "assistant" || message.tab === "result") {
                    this.activeTab = message.tab;
                    if (message.tab === "problem" && !this.currentProblem) {
                        await this.syncProblemFromActiveContext(undefined, true);
                    }
                    if (message.tab === "result") {
                        this.hasUnreadResult = false;
                    }
                    await this.pushFullState();
                }
                break;
            }
            case "codeNow": {
                if (this.currentNode) {
                    await vscode.commands.executeCommand("leetcode.showProblem", this.currentNode);
                }
                break;
            }
            case "runTest": {
                const editor = assistantContextManager.getTrackedEditor();
                await vscode.commands.executeCommand("leetcode.testSolution", editor ? editor.document.uri : undefined);
                break;
            }
            case "runSubmit": {
                const editor = assistantContextManager.getTrackedEditor();
                await vscode.commands.executeCommand("leetcode.submitSolution", editor ? editor.document.uri : undefined);
                break;
            }
            case "toggleSidebar": {
                await vscode.commands.executeCommand("workbench.action.toggleSidebarVisibility");
                break;
            }
            case "askDebugFromResult": {
                this.activeTab = "assistant";
                await assistantChatService.setMode("debug");
                await this.pushFullState();
                await assistantChatService.sendUserMessage(
                    "Please analyze my latest test/submission result together with my current code, identify the root cause, and suggest a minimal fix.",
                    "debug",
                );
                break;
            }
            case "sendMessage": {
                const text: string = (message.text || "").trim();
                if (text) {
                    await assistantChatService.sendUserMessage(text, message.mode);
                }
                break;
            }
            case "setMode": {
                if (message.mode === "hint" || message.mode === "debug" || message.mode === "explain") {
                    await assistantChatService.setMode(message.mode);
                }
                break;
            }
            case "setIncludeContext": {
                assistantChatService.setIncludeContext(Boolean(message.includeContext));
                break;
            }
            case "stopGeneration": {
                assistantChatService.cancelActiveRequest();
                break;
            }
            case "clearChat": {
                await assistantChatService.clearCurrentSession();
                break;
            }
            case "configure": {
                await assistantChatService.configureAssistant();
                break;
            }
            case "copyCode": {
                if (typeof message.code === "string") {
                    await assistantChatService.copyCode(message.code);
                }
                break;
            }
            case "insertCode": {
                if (typeof message.code === "string") {
                    await assistantChatService.insertCodeIntoEditor(message.code);
                }
                break;
            }
            default:
                break;
        }
    }

    private async consumePendingPrompt(): Promise<void> {
        const pending = this.pendingPrompt;
        if (!pending) {
            return;
        }
        this.pendingPrompt = undefined;
        if (pending.autoSend) {
            await assistantChatService.sendUserMessage(pending.text, pending.mode);
        } else if (this.panel) {
            this.panel.webview.postMessage({
                command: "prefillInput",
                text: pending.text,
            });
        }
    }

    private async pushFullState(): Promise<void> {
        if (!this.panel || !this.webviewReady) {
            return;
        }
        const assistantState = await assistantChatService.getStateSnapshot();
        const problemPayload: IRenderedProblemPayload | null = this.currentProblem
            ? this.renderProblemPayload(this.currentProblem)
            : null;
        const resultPayload: IRenderedResultPayload | null = this.currentResult
            ? {
                statusTitle: this.currentResult.statusTitle,
                isAccepted: this.currentResult.isAccepted,
                messages: this.currentResult.messages,
                sections: this.currentResult.sections,
            }
            : null;

        this.panel.webview.postMessage({
            command: "workbenchUpdate",
            state: {
                activeTab: this.activeTab,
                hasProblem: Boolean(problemPayload),
                hasResult: Boolean(resultPayload),
                hasUnreadResult: this.hasUnreadResult,
                problem: problemPayload,
                result: resultPayload,
                assistant: assistantState,
            },
        });
    }

    private renderProblemPayload(desc: IParsedProblemDescription): IRenderedProblemPayload {
        const tagsHtml: string = desc.tags.length > 0
            ? markdownEngine.render(desc.tags.map((t: string) => `[\`${t}\`](${this.getTagLink(t)})`).join(" | "))
            : "";
        const companiesHtml: string = desc.companies.length > 0
            ? markdownEngine.render(desc.companies.map((c: string) => `\`${c}\``).join(" | "))
            : "";
        const linksHtml: string = desc.url
            ? markdownEngine.render(
                `[Submissions](${this.getSubmissionsLink(desc.url)}) | [Solutions](${this.getSolutionsLink(desc.url)})`,
            )
            : "";

        return {
            id: desc.id,
            title: desc.title,
            url: desc.url,
            category: desc.category,
            difficulty: desc.difficulty,
            likes: desc.likes,
            dislikes: desc.dislikes,
            tagsHtml,
            companiesHtml,
            bodyHtml: desc.bodyHtml,
            linksHtml,
        };
    }

    private getTagLink(tag: string): string {
        const endPoint: string = getLeetCodeEndpoint();
        if (endPoint === Endpoint.LeetCodeCN) {
            return `https://leetcode.cn/tag/${tag}?source=vscode`;
        } else if (endPoint === Endpoint.LeetCode) {
            return `https://leetcode.com/tag/${tag}?source=vscode`;
        }
        return "https://leetcode.com?source=vscode";
    }

    private getSolutionsLink(url: string): string {
        return url.replace("/description/", "/solutions/") + "?source=vscode";
    }

    private getSubmissionsLink(url: string): string {
        return url.replace("/description/", "/submissions/") + "?source=vscode";
    }

    private buildWebviewHtml(): string {
        const nonce: string = crypto.randomBytes(16).toString("hex");
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src vscode-resource: 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style nonce="${nonce}">
        * {
            box-sizing: border-box;
        }
        html, body {
            height: 100%;
            margin: 0;
            padding: 0;
            color: var(--vscode-foreground);
            background: var(--vscode-editor-background);
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            line-height: 1.55;
        }
        .workbench {
            display: flex;
            flex-direction: column;
            height: 100vh;
            overflow: hidden;
        }
        /* Top unified navigation bar */
        .top-nav {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 8px 12px;
            border-bottom: 1px solid var(--vscode-panel-border);
            background: var(--vscode-sideBar-background);
            flex-shrink: 0;
        }
        .nav-tabs {
            display: inline-flex;
            gap: 4px;
            background: var(--vscode-input-background);
            padding: 3px;
            border-radius: 6px;
        }
        .nav-tab {
            border: none;
            background: transparent;
            color: var(--vscode-descriptionForeground);
            padding: 5px 12px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 12px;
            font-weight: 500;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            white-space: nowrap;
        }
        .nav-tab:hover {
            color: var(--vscode-foreground);
        }
        .nav-tab.active {
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
        }
        .tab-dot {
            width: 6px;
            height: 6px;
            border-radius: 50%;
            display: inline-block;
        }
        .tab-dot.ok { background: #3fb950; }
        .tab-dot.fail { background: #f85149; }
        .nav-actions {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            flex-wrap: wrap;
        }
        .btn {
            border: none;
            border-radius: 4px;
            padding: 5px 10px;
            font-size: 12px;
            cursor: pointer;
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            white-space: nowrap;
        }
        .btn:hover {
            background: var(--vscode-button-hoverBackground);
        }
        .btn:disabled {
            opacity: 0.55;
            cursor: not-allowed;
        }
        .btn-secondary {
            background: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }
        .btn-secondary:hover {
            background: var(--vscode-button-secondaryHoverBackground);
        }
        .btn-danger {
            background: var(--vscode-errorForeground, #d9534f);
            color: #ffffff;
        }
        .pane {
            flex: 1;
            min-height: 0;
            display: none;
            flex-direction: column;
            overflow: hidden;
        }
        .pane.active {
            display: flex;
        }

        /* Tab 1: Problem Description */
        .problem-scroll {
            flex: 1;
            overflow-y: auto;
            padding: 14px 16px 24px 16px;
        }
        .problem-title {
            margin: 0 0 10px 0;
            font-size: 18px;
            font-weight: 600;
            line-height: 1.35;
        }
        .problem-title a {
            color: var(--vscode-textLink-foreground);
            text-decoration: none;
        }
        .problem-title a:hover {
            text-decoration: underline;
        }
        .meta-strip {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            align-items: center;
            margin-bottom: 12px;
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
        }
        .meta-pill {
            padding: 2px 8px;
            border-radius: 12px;
            background: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
            font-size: 11px;
        }
        .problem-details {
            margin: 6px 0;
            font-size: 12px;
        }
        .problem-details summary {
            cursor: pointer;
            color: var(--vscode-descriptionForeground);
            user-select: none;
        }
        .problem-body {
            margin-top: 12px;
            word-break: break-word;
        }
        .problem-body img {
            max-width: 100%;
            height: auto;
        }
        .problem-body pre {
            background: var(--vscode-textCodeBlock-background);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 6px;
            padding: 10px 12px;
            overflow-x: auto;
            margin: 10px 0;
        }
        .problem-body pre code {
            white-space: pre;
            word-break: normal;
            background: transparent;
            padding: 0;
            font-family: var(--vscode-editor-font-family, monospace);
            font-size: 12px;
        }
        .problem-body code {
            font-family: var(--vscode-editor-font-family, monospace);
            font-size: 0.92em;
            background: var(--vscode-textCodeBlock-background);
            padding: 1px 4px;
            border-radius: 3px;
            word-break: normal;
            overflow-wrap: break-word;
        }
        .problem-footer {
            margin-top: 18px;
            padding-top: 12px;
            border-top: 1px solid var(--vscode-panel-border);
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            font-size: 12px;
        }
        .problem-footer a {
            color: var(--vscode-textLink-foreground);
        }

        /* Tab 2: AI Assistant (full height) */
        .ai-header {
            padding: 8px 12px;
            border-bottom: 1px solid var(--vscode-panel-border);
            background: var(--vscode-sideBar-background);
            display: flex;
            flex-direction: column;
            gap: 6px;
            flex-shrink: 0;
        }
        .mode-bar {
            display: flex;
            gap: 4px;
            background: var(--vscode-input-background);
            padding: 3px;
            border-radius: 6px;
        }
        .mode-btn {
            flex: 1;
            border: none;
            background: transparent;
            color: var(--vscode-descriptionForeground);
            padding: 5px 8px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 12px;
            font-weight: 500;
            white-space: nowrap;
        }
        .mode-btn:hover {
            color: var(--vscode-foreground);
        }
        .mode-btn.active {
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
        }
        .context-bar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 6px 10px;
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
        }
        .context-info {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 5px;
            min-width: 0;
        }
        .context-title {
            color: var(--vscode-foreground);
            font-weight: 500;
        }
        .badge {
            background: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
            padding: 1px 6px;
            border-radius: 10px;
            font-size: 11px;
            white-space: nowrap;
        }
        .context-toggle {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            cursor: pointer;
            white-space: nowrap;
            flex-shrink: 0;
        }
        .config-banner {
            margin: 8px 12px 0 12px;
            padding: 8px 10px;
            border-radius: 6px;
            border: 1px solid var(--vscode-inputValidation-warningBorder, #cca700);
            background: var(--vscode-inputValidation-warningBackground, rgba(204, 167, 0, 0.12));
            font-size: 12px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            flex-shrink: 0;
        }
        .config-banner.hidden {
            display: none;
        }
        .messages {
            flex: 1;
            overflow-y: auto;
            padding: 12px;
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        .empty-state {
            margin: auto 0;
            padding: 18px 10px;
            text-align: center;
            color: var(--vscode-descriptionForeground);
        }
        .empty-title {
            font-size: 14px;
            font-weight: 600;
            color: var(--vscode-foreground);
            margin-bottom: 6px;
        }
        .empty-desc {
            font-size: 12px;
            margin-bottom: 14px;
        }
        .quick-chips {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            justify-content: center;
        }
        .chip {
            border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
            background: var(--vscode-sideBar-background);
            color: var(--vscode-foreground);
            border-radius: 14px;
            padding: 5px 11px;
            font-size: 12px;
            cursor: pointer;
        }
        .chip:hover {
            border-color: var(--vscode-focusBorder);
            background: var(--vscode-list-hoverBackground);
        }
        .msg {
            display: flex;
            flex-direction: column;
            gap: 4px;
            max-width: 100%;
        }
        .msg-meta {
            font-size: 11px;
            color: var(--vscode-descriptionForeground);
            display: flex;
            align-items: center;
            gap: 6px;
        }
        .msg-user .msg-meta {
            justify-content: flex-end;
        }
        .msg-bubble {
            padding: 9px 12px;
            border-radius: 8px;
            overflow-wrap: break-word;
            word-break: normal;
        }
        .msg-user .msg-bubble {
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            align-self: flex-end;
            max-width: 90%;
            white-space: pre-wrap;
        }
        .msg-assistant .msg-bubble {
            background: var(--vscode-sideBar-background);
            border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
        }
        .msg-assistant.error .msg-bubble {
            border-color: var(--vscode-inputValidation-errorBorder, #f14c4c);
        }
        .msg-bubble p { margin: 0.45em 0; }
        .msg-bubble p:first-child { margin-top: 0; }
        .msg-bubble p:last-child { margin-bottom: 0; }
        .msg-bubble ul, .msg-bubble ol { margin: 0.45em 0; padding-left: 18px; }
        .msg-bubble code {
            font-family: var(--vscode-editor-font-family, monospace);
            font-size: 0.92em;
            background: var(--vscode-textCodeBlock-background);
            padding: 1px 4px;
            border-radius: 3px;
            word-break: normal;
            overflow-wrap: break-word;
        }
        .code-wrapper {
            margin: 8px 0;
            border: 1px solid var(--vscode-panel-border);
            border-radius: 6px;
            overflow: hidden;
            background: var(--vscode-textCodeBlock-background);
        }
        .code-toolbar {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
            padding: 4px 10px;
            border-bottom: 1px solid var(--vscode-panel-border);
            background: var(--vscode-editorGroupHeader-tabsBackground, transparent);
        }
        .code-action-btn {
            border: none;
            background: transparent;
            color: var(--vscode-textLink-foreground);
            font-size: 11px;
            cursor: pointer;
            padding: 2px 4px;
        }
        .code-action-btn:hover {
            text-decoration: underline;
        }
        .code-wrapper pre {
            margin: 0;
            padding: 9px 11px;
            overflow-x: auto;
        }
        .code-wrapper pre code {
            background: transparent;
            padding: 0;
            font-size: 12px;
            white-space: pre;
            word-break: normal;
            overflow-wrap: normal;
        }
        details.reasoning-box {
            margin-bottom: 8px;
            border: 1px dashed var(--vscode-panel-border);
            border-radius: 6px;
            padding: 4px 8px;
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
        }
        details.reasoning-box summary {
            cursor: pointer;
            user-select: none;
            font-weight: 500;
        }
        .composer {
            border-top: 1px solid var(--vscode-panel-border);
            background: var(--vscode-sideBar-background);
            padding: 9px 12px;
            display: flex;
            flex-direction: column;
            gap: 6px;
            flex-shrink: 0;
        }
        .composer textarea {
            width: 100%;
            min-height: 58px;
            max-height: 150px;
            resize: vertical;
            padding: 8px 10px;
            border-radius: 6px;
            border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
            background: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            outline: none;
        }
        .composer textarea:focus {
            border-color: var(--vscode-focusBorder);
        }
        .composer-footer {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
        }
        .footer-left {
            display: flex;
            align-items: center;
            gap: 8px;
            min-width: 0;
        }
        .model-tag {
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
            cursor: pointer;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            max-width: 180px;
        }
        .model-tag:hover {
            color: var(--vscode-textLink-foreground);
            text-decoration: underline;
        }

        /* Tab 3: Submission / Test Result */
        .result-scroll {
            flex: 1;
            overflow-y: auto;
            padding: 14px 16px;
        }
        .result-card {
            border-radius: 8px;
            border: 1px solid var(--vscode-panel-border);
            background: var(--vscode-sideBar-background);
            padding: 12px 14px;
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .result-card.accepted {
            border-color: #3fb950;
        }
        .result-card.failed {
            border-color: #f85149;
        }
        .result-status {
            font-size: 16px;
            font-weight: 600;
            margin: 0;
        }
        .result-card.accepted .result-status { color: #3fb950; }
        .result-card.failed .result-status { color: #f85149; }
        .result-section-title {
            font-size: 12px;
            font-weight: 600;
            color: var(--vscode-descriptionForeground);
            margin: 4px 0;
        }
        .result-pre {
            margin: 0;
            padding: 8px 10px;
            border-radius: 6px;
            border: 1px solid var(--vscode-panel-border);
            background: var(--vscode-textCodeBlock-background);
            font-family: var(--vscode-editor-font-family, monospace);
            font-size: 12px;
            white-space: pre-wrap;
            overflow-x: auto;
        }

        /* Highlight.js theme-aware colors */
        .hljs-keyword, .hljs-selector-tag, .hljs-literal, .hljs-section { color: #569cd6; }
        .hljs-string, .hljs-title, .hljs-name, .hljs-type, .hljs-attr { color: #ce9178; }
        .hljs-number, .hljs-built_in { color: #b5cea8; }
        .hljs-comment, .hljs-quote { color: #6a9955; font-style: italic; }
        .hljs-function, .hljs-params { color: #dcdcaa; }
        body.vscode-light .hljs-keyword, body.vscode-light .hljs-selector-tag { color: #0000ff; }
        body.vscode-light .hljs-string, body.vscode-light .hljs-attr { color: #a31515; }
        body.vscode-light .hljs-number, body.vscode-light .hljs-built_in { color: #098658; }
        body.vscode-light .hljs-comment { color: #008000; }
        body.vscode-light .hljs-function { color: #795e26; }
    </style>
</head>
<body>
    <div class="workbench">
        <div class="top-nav">
            <div class="nav-tabs" role="tablist">
                <button class="nav-tab active" data-tab="problem">Problem</button>
                <button class="nav-tab" data-tab="assistant">AI Assistant</button>
                <button class="nav-tab" data-tab="result" id="resultTabBtn">Result</button>
            </div>
            <div class="nav-actions">
                <button class="btn btn-secondary" id="topTestBtn" title="Run LeetCode test cases">Test</button>
                <button class="btn" id="topSubmitBtn" title="Submit solution to LeetCode">Submit</button>
                <button class="btn btn-secondary" id="toggleSidebarBtn" title="Toggle left Explorer sidebar for more space">Sidebar</button>
            </div>
        </div>

        <!-- Pane 1: Problem Description -->
        <div class="pane active" id="pane-problem">
            <div class="problem-scroll" id="problemContainer"></div>
        </div>

        <!-- Pane 2: AI Assistant -->
        <div class="pane" id="pane-assistant">
            <div class="ai-header">
                <div class="mode-bar" role="tablist">
                    <button class="mode-btn active" data-mode="hint" title="Spoiler-free step-by-step clues without revealing the full code">Hint</button>
                    <button class="mode-btn" data-mode="debug" title="Diagnose bugs, edge cases, and complexity bottlenecks using your code and test output">Debug</button>
                    <button class="mode-btn" data-mode="explain" title="Directly walk through the optimal approach, complexity, and reference solution">Explain</button>
                </div>
                <div class="context-bar">
                    <div class="context-info">
                        <span class="context-title" id="contextTitle">Loading problem context...</span>
                        <span id="contextBadges"></span>
                    </div>
                    <label class="context-toggle" title="Attach current problem description, editor code, and latest test output">
                        <input type="checkbox" id="includeContextCheckbox" checked />
                        <span>Include code</span>
                    </label>
                </div>
            </div>

            <div class="config-banner hidden" id="configBanner">
                <span id="configReason">API key is not configured yet</span>
                <button class="btn" id="bannerConfigBtn">Configure</button>
            </div>

            <div class="messages" id="messages"></div>

            <div class="composer">
                <textarea id="inputBox" placeholder="Stuck? Ask a question (Enter to send, Shift+Enter for newline)..."></textarea>
                <div class="composer-footer">
                    <div class="footer-left">
                        <span class="model-tag" id="modelTag" title="Click to configure model provider and API key">Model: -</span>
                        <button class="btn btn-secondary" id="clearBtn" title="Clear chat history for this problem">Clear</button>
                    </div>
                    <div>
                        <button class="btn btn-danger" id="stopBtn" style="display:none;">Stop</button>
                        <button class="btn" id="sendBtn">Send</button>
                    </div>
                </div>
            </div>
        </div>

        <!-- Pane 3: Submission / Test Result -->
        <div class="pane" id="pane-result">
            <div class="result-scroll" id="resultContainer"></div>
        </div>
    </div>

    <script nonce="${nonce}">
        (function () {
            const vscode = acquireVsCodeApi();

            const navTabs = Array.prototype.slice.call(document.querySelectorAll('.nav-tab'));
            const resultTabBtn = document.getElementById('resultTabBtn');
            const panes = {
                problem: document.getElementById('pane-problem'),
                assistant: document.getElementById('pane-assistant'),
                result: document.getElementById('pane-result')
            };

            const problemContainer = document.getElementById('problemContainer');
            const resultContainer = document.getElementById('resultContainer');
            const messagesEl = document.getElementById('messages');
            const inputBox = document.getElementById('inputBox');
            const sendBtn = document.getElementById('sendBtn');
            const stopBtn = document.getElementById('stopBtn');
            const clearBtn = document.getElementById('clearBtn');
            const modelTag = document.getElementById('modelTag');
            const configBanner = document.getElementById('configBanner');
            const configReason = document.getElementById('configReason');
            const bannerConfigBtn = document.getElementById('bannerConfigBtn');
            const contextTitle = document.getElementById('contextTitle');
            const contextBadges = document.getElementById('contextBadges');
            const includeContextCheckbox = document.getElementById('includeContextCheckbox');
            const modeButtons = Array.prototype.slice.call(document.querySelectorAll('.mode-btn'));

            let currentState = null;

            const MODE_DESCRIPTIONS = {
                hint: 'Hint mode: gives spoiler-free next-step clues based on your code without revealing the complete solution.',
                debug: 'Debug mode: inspects your editor code and latest test/submission output to pinpoint bugs and edge cases.',
                explain: 'Explain mode: walks through the optimal intuition, time/space complexity, and a clean reference solution.'
            };

            const QUICK_PROMPTS = [
                { label: 'Give me a first hint', text: 'I am stuck on this problem. Give me a spoiler-free first hint to get started without showing the full solution.', mode: 'hint' },
                { label: 'Find bugs in my code', text: 'Please check my current code for logic bugs, edge cases, or potential failures.', mode: 'debug' },
                { label: 'Analyze complexity', text: 'Analyze the time and space complexity of my current approach and hint at whether it can be optimized.', mode: 'hint' },
                { label: 'Explain optimal solution', text: 'Explain the optimal approach, time and space complexity, and provide a clean reference solution.', mode: 'explain' }
            ];

            navTabs.forEach(function (btn) {
                btn.addEventListener('click', function () {
                    vscode.postMessage({ command: 'switchTab', tab: btn.getAttribute('data-tab') });
                });
            });

            document.getElementById('topTestBtn').addEventListener('click', function () {
                vscode.postMessage({ command: 'runTest' });
            });
            document.getElementById('topSubmitBtn').addEventListener('click', function () {
                vscode.postMessage({ command: 'runSubmit' });
            });
            document.getElementById('toggleSidebarBtn').addEventListener('click', function () {
                vscode.postMessage({ command: 'toggleSidebar' });
            });

            function sendCurrentInput(overrideText, overrideMode) {
                const isGenerating = currentState && currentState.assistant && currentState.assistant.isGenerating;
                const text = (typeof overrideText === 'string' ? overrideText : inputBox.value).trim();
                if (!text || isGenerating) {
                    return;
                }
                if (typeof overrideText !== 'string') {
                    inputBox.value = '';
                }
                vscode.postMessage({
                    command: 'sendMessage',
                    text: text,
                    mode: overrideMode || (currentState && currentState.assistant ? currentState.assistant.mode : 'hint')
                });
            }

            modeButtons.forEach(function (btn) {
                btn.addEventListener('click', function () {
                    vscode.postMessage({ command: 'setMode', mode: btn.getAttribute('data-mode') });
                });
            });
            includeContextCheckbox.addEventListener('change', function () {
                vscode.postMessage({ command: 'setIncludeContext', includeContext: includeContextCheckbox.checked });
            });
            sendBtn.addEventListener('click', function () { sendCurrentInput(); });
            stopBtn.addEventListener('click', function () { vscode.postMessage({ command: 'stopGeneration' }); });
            clearBtn.addEventListener('click', function () { vscode.postMessage({ command: 'clearChat' }); });
            modelTag.addEventListener('click', function () { vscode.postMessage({ command: 'configure' }); });
            bannerConfigBtn.addEventListener('click', function () { vscode.postMessage({ command: 'configure' }); });
            inputBox.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                    e.preventDefault();
                    sendCurrentInput();
                }
            });

            function renderProblemPane(problem) {
                if (!problem) {
                    problemContainer.innerHTML = '';
                    const empty = document.createElement('div');
                    empty.className = 'empty-state';
                    empty.innerHTML = '<div class="empty-title">No problem selected</div><div class="empty-desc">Click any problem in the Problems explorer to open its description on the left and your solution file on the right.</div>';
                    problemContainer.appendChild(empty);
                    return;
                }

                const titleLink = problem.url
                    ? '<a href="' + escapeAttr(problem.url) + '">#' + escapeHtml(problem.id) + ' ' + escapeHtml(problem.title) + '</a>'
                    : '#' + escapeHtml(problem.id) + ' ' + escapeHtml(problem.title);

                const tagsSection = problem.tagsHtml
                    ? '<details class="problem-details"><summary><strong>Tags</strong></summary><div>' + problem.tagsHtml + '</div></details>'
                    : '';
                const companiesSection = problem.companiesHtml
                    ? '<details class="problem-details"><summary><strong>Companies</strong></summary><div>' + problem.companiesHtml + '</div></details>'
                    : '';

                problemContainer.innerHTML = ''
                    + '<h1 class="problem-title">' + titleLink + '</h1>'
                    + '<div class="meta-strip">'
                    + (problem.difficulty ? '<span class="meta-pill">' + escapeHtml(problem.difficulty) + '</span>' : '')
                    + (problem.category ? '<span class="meta-pill">' + escapeHtml(problem.category) + '</span>' : '')
                    + '<span>Likes: ' + escapeHtml(problem.likes) + '</span>'
                    + '<span>Dislikes: ' + escapeHtml(problem.dislikes) + '</span>'
                    + '</div>'
                    + tagsSection
                    + companiesSection
                    + '<div class="problem-body">' + problem.bodyHtml + '</div>'
                    + '<div class="problem-footer">'
                    + '<div>' + problem.linksHtml + '</div>'
                    + '<div style="display:flex;gap:8px;">'
                    + '<button class="btn btn-secondary" id="problemCodeNowBtn">Open Code File</button>'
                    + '<button class="btn" id="problemAskAiBtn">Stuck? Ask AI</button>'
                    + '</div>'
                    + '</div>';

                const codeNowBtn = document.getElementById('problemCodeNowBtn');
                if (codeNowBtn) {
                    codeNowBtn.addEventListener('click', function () {
                        vscode.postMessage({ command: 'codeNow' });
                    });
                }
                const askBtn = document.getElementById('problemAskAiBtn');
                if (askBtn) {
                    askBtn.addEventListener('click', function () {
                        vscode.postMessage({ command: 'switchTab', tab: 'assistant' });
                    });
                }
            }

            function renderResultPane(result) {
                resultContainer.innerHTML = '';
                if (!result) {
                    const empty = document.createElement('div');
                    empty.className = 'empty-state';
                    const title = document.createElement('div');
                    title.className = 'empty-title';
                    title.textContent = 'No test or submission result yet';
                    const desc = document.createElement('div');
                    desc.className = 'empty-desc';
                    desc.textContent = 'Run Test or Submit from the top bar or CodeLens and results will appear right here.';
                    const btn = document.createElement('button');
                    btn.className = 'btn';
                    btn.textContent = 'Run Test';
                    btn.addEventListener('click', function () {
                        vscode.postMessage({ command: 'runTest' });
                    });
                    empty.appendChild(title);
                    empty.appendChild(desc);
                    empty.appendChild(btn);
                    resultContainer.appendChild(empty);
                    return;
                }

                const card = document.createElement('div');
                card.className = 'result-card ' + (result.isAccepted ? 'accepted' : 'failed');

                const status = document.createElement('h2');
                status.className = 'result-status';
                status.textContent = result.statusTitle;
                card.appendChild(status);

                if (result.messages && result.messages.length > 0) {
                    const ul = document.createElement('ul');
                    ul.style.margin = '0';
                    ul.style.paddingLeft = '18px';
                    result.messages.forEach(function (m) {
                        const li = document.createElement('li');
                        li.textContent = m;
                        ul.appendChild(li);
                    });
                    card.appendChild(ul);
                }

                if (result.sections && result.sections.length > 0) {
                    result.sections.forEach(function (sec) {
                        const t = document.createElement('div');
                        t.className = 'result-section-title';
                        t.textContent = sec.title;
                        const pre = document.createElement('pre');
                        pre.className = 'result-pre';
                        pre.textContent = sec.content;
                        card.appendChild(t);
                        card.appendChild(pre);
                    });
                }

                const debugBtn = document.createElement('button');
                debugBtn.className = 'btn';
                debugBtn.textContent = result.isAccepted ? 'Analyze Complexity & Optimizations with AI' : 'Debug This Result with AI';
                debugBtn.addEventListener('click', function () {
                    vscode.postMessage({ command: 'askDebugFromResult' });
                });
                card.appendChild(debugBtn);

                resultContainer.appendChild(card);
            }

            function enhanceCodeBlocks(container) {
                const pres = container.querySelectorAll('pre');
                Array.prototype.forEach.call(pres, function (pre) {
                    if (pre.parentElement && pre.parentElement.classList.contains('code-wrapper')) {
                        return;
                    }
                    const codeEl = pre.querySelector('code');
                    const rawCode = codeEl ? codeEl.textContent : pre.textContent;
                    const wrapper = document.createElement('div');
                    wrapper.className = 'code-wrapper';

                    const toolbar = document.createElement('div');
                    toolbar.className = 'code-toolbar';

                    const copyBtn = document.createElement('button');
                    copyBtn.className = 'code-action-btn';
                    copyBtn.textContent = 'Copy';
                    copyBtn.addEventListener('click', function () {
                        vscode.postMessage({ command: 'copyCode', code: rawCode || '' });
                    });

                    const insertBtn = document.createElement('button');
                    insertBtn.className = 'code-action-btn';
                    insertBtn.textContent = 'Insert into Editor';
                    insertBtn.addEventListener('click', function () {
                        vscode.postMessage({ command: 'insertCode', code: rawCode || '' });
                    });

                    toolbar.appendChild(copyBtn);
                    toolbar.appendChild(insertBtn);
                    pre.parentNode.insertBefore(wrapper, pre);
                    wrapper.appendChild(toolbar);
                    wrapper.appendChild(pre);
                });
            }

            function renderMessageElement(msg) {
                const wrapper = document.createElement('div');
                wrapper.className = 'msg msg-' + msg.role + (msg.error ? ' error' : '');
                wrapper.setAttribute('data-msg-id', msg.id);

                const meta = document.createElement('div');
                meta.className = 'msg-meta';
                const modeLabelMap = { hint: 'Hint', debug: 'Debug', explain: 'Explain' };
                const modeSuffix = msg.mode && modeLabelMap[msg.mode] ? ' · ' + modeLabelMap[msg.mode] : '';
                meta.textContent = (msg.role === 'user' ? 'You' : 'AI Assistant') + modeSuffix;
                wrapper.appendChild(meta);

                const bubble = document.createElement('div');
                bubble.className = 'msg-bubble';

                if (msg.role === 'user') {
                    bubble.textContent = msg.rawContent;
                } else {
                    if (msg.reasoningHtml) {
                        const details = document.createElement('details');
                        details.className = 'reasoning-box';
                        const summary = document.createElement('summary');
                        summary.textContent = 'Reasoning';
                        const body = document.createElement('div');
                        body.innerHTML = msg.reasoningHtml;
                        details.appendChild(summary);
                        details.appendChild(body);
                        bubble.appendChild(details);
                    }
                    const contentDiv = document.createElement('div');
                    if (msg.html) {
                        contentDiv.innerHTML = msg.html;
                        enhanceCodeBlocks(contentDiv);
                    } else if (msg.streaming) {
                        contentDiv.textContent = 'Thinking...';
                    }
                    bubble.appendChild(contentDiv);
                }

                wrapper.appendChild(bubble);
                return wrapper;
            }

            function renderEmptyChat(mode) {
                const box = document.createElement('div');
                box.className = 'empty-state';

                const title = document.createElement('div');
                title.className = 'empty-title';
                title.textContent = 'Stuck on a problem? Ask anything';

                const desc = document.createElement('div');
                desc.className = 'empty-desc';
                desc.textContent = MODE_DESCRIPTIONS[mode] || MODE_DESCRIPTIONS.hint;

                const chips = document.createElement('div');
                chips.className = 'quick-chips';
                QUICK_PROMPTS.forEach(function (item) {
                    const chip = document.createElement('button');
                    chip.className = 'chip';
                    chip.textContent = item.label;
                    chip.addEventListener('click', function () {
                        sendCurrentInput(item.text, item.mode);
                    });
                    chips.appendChild(chip);
                });

                box.appendChild(title);
                box.appendChild(desc);
                box.appendChild(chips);
                return box;
            }

            function renderContextSummary(summary) {
                contextTitle.textContent = summary ? summary.title : 'No active problem file';
                contextBadges.innerHTML = '';
                if (summary && summary.badges) {
                    summary.badges.forEach(function (b) {
                        const span = document.createElement('span');
                        span.className = 'badge';
                        span.textContent = b;
                        contextBadges.appendChild(span);
                    });
                }
            }

            function renderAssistantPane(aiState) {
                modeButtons.forEach(function (btn) {
                    btn.classList.toggle('active', btn.getAttribute('data-mode') === aiState.mode);
                });
                includeContextCheckbox.checked = Boolean(aiState.includeContext);
                renderContextSummary(aiState.contextSummary);
                modelTag.textContent = 'Model: ' + (aiState.modelName || 'Not configured');

                if (aiState.configured) {
                    configBanner.classList.add('hidden');
                } else {
                    configReason.textContent = aiState.configReason || 'API key is not configured yet';
                    configBanner.classList.remove('hidden');
                }

                sendBtn.style.display = aiState.isGenerating ? 'none' : 'inline-block';
                stopBtn.style.display = aiState.isGenerating ? 'inline-block' : 'none';
                clearBtn.disabled = aiState.isGenerating || !aiState.messages || aiState.messages.length === 0;

                messagesEl.innerHTML = '';
                if (!aiState.messages || aiState.messages.length === 0) {
                    messagesEl.appendChild(renderEmptyChat(aiState.mode));
                } else {
                    aiState.messages.forEach(function (msg) {
                        messagesEl.appendChild(renderMessageElement(msg));
                    });
                    messagesEl.scrollTop = messagesEl.scrollHeight;
                }
            }

            function renderWorkbench(state) {
                const prevProblemId = currentState && currentState.problem ? currentState.problem.id : null;
                const nextProblemId = state.problem ? state.problem.id : null;
                const problemChanged = prevProblemId !== nextProblemId || !problemContainer.innerHTML;
                currentState = state;

                navTabs.forEach(function (btn) {
                    btn.classList.toggle('active', btn.getAttribute('data-tab') === state.activeTab);
                });
                Object.keys(panes).forEach(function (k) {
                    panes[k].classList.toggle('active', k === state.activeTab);
                });

                resultTabBtn.innerHTML = 'Result' + (state.result
                    ? ' <span class="tab-dot ' + (state.result.isAccepted ? 'ok' : 'fail') + '"></span>'
                    : '');

                if (problemChanged) {
                    renderProblemPane(state.problem);
                    problemContainer.scrollTop = 0;
                }
                renderResultPane(state.result);
                if (state.assistant) {
                    renderAssistantPane(state.assistant);
                }
                if (state.activeTab === 'assistant') {
                    setTimeout(function () { inputBox.focus(); }, 30);
                }
            }

            function escapeHtml(str) {
                return String(str || '')
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;');
            }

            function escapeAttr(str) {
                return escapeHtml(str).replace(/'/g, '&#39;');
            }

            window.addEventListener('message', function (event) {
                const payload = event.data;
                if (!payload || !payload.command) {
                    return;
                }
                if (payload.command === 'workbenchUpdate') {
                    renderWorkbench(payload.state);
                } else if (payload.command === 'contextUpdate') {
                    renderContextSummary(payload.contextSummary);
                } else if (payload.command === 'streamUpdate') {
                    const existing = messagesEl.querySelector('[data-msg-id="' + payload.message.id + '"]');
                    const updatedEl = renderMessageElement(payload.message);
                    if (existing) {
                        existing.replaceWith(updatedEl);
                    } else {
                        messagesEl.appendChild(updatedEl);
                    }
                    messagesEl.scrollTop = messagesEl.scrollHeight;
                } else if (payload.command === 'prefillInput') {
                    inputBox.value = payload.text || '';
                    inputBox.focus();
                }
            });

            vscode.postMessage({ command: 'ready' });
        })();
    </script>
</body>
</html>`;
    }
}

export const leetCodeWorkbenchProvider: LeetCodeWorkbenchProvider = new LeetCodeWorkbenchProvider();
