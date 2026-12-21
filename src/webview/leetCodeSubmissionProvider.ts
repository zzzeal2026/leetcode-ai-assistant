// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

import * as crypto from "crypto";
import { ViewColumn } from "vscode";
import { assistantContextManager } from "../assistant/assistantContextManager";
import { openKeybindingsEditor, promptHintMessage } from "../utils/uiUtils";
import { ILeetCodeWebviewOption, LeetCodeWebview } from "./LeetCodeWebview";
import { leetCodeWorkbenchProvider } from "./leetCodeWorkbenchProvider";
import { markdownEngine } from "./markdownEngine";

class LeetCodeSubmissionProvider extends LeetCodeWebview {

    protected readonly viewType: string = "leetcode.submission";
    private result: IResult;

    public show(resultString: string, filePath?: string): void {
        this.result = this.parseResult(resultString);
        assistantContextManager.recordSubmissionResult(resultString, filePath);
        this.showWebviewInternal();
        this.showKeybindingsHint();
    }

    protected getWebviewOption(): ILeetCodeWebviewOption {
        return {
            title: "Submission",
            viewColumn: ViewColumn.Two,
        };
    }

    protected getWebviewContent(): string {
        const styles: string = markdownEngine.getStyles();
        const title: string = `## ${this.result.messages[0]}`;
        const messages: string[] = this.result.messages.slice(1).map((m: string) => `* ${m}`);
        const sections: string[] = Object.keys(this.result)
            .filter((key: string) => key !== "messages")
            .map((key: string) => [
                `### ${key}`,
                "```",
                this.result[key].join("\n"),
                "```",
            ].join("\n"));
        const body: string = markdownEngine.render([
            title,
            ...messages,
            ...sections,
        ].join("\n"));
        const nonce: string = crypto.randomBytes(16).toString("hex");
        return `
            <!DOCTYPE html>
            <html>
            <head>
                <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; script-src vscode-resource: 'nonce-${nonce}'; style-src vscode-resource: 'nonce-${nonce}';"/>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                ${styles}
                <style nonce="${nonce}">
                    .ask-ai-bar {
                        margin-top: 16px;
                        padding-top: 12px;
                        border-top: 1px solid var(--vscode-panel-border);
                    }
                    #askAiDebug {
                        border: 0;
                        border-radius: 4px;
                        padding: 6px 14px;
                        cursor: pointer;
                        color: var(--vscode-button-foreground);
                        background-color: var(--vscode-button-background);
                    }
                    #askAiDebug:hover {
                        background-color: var(--vscode-button-hoverBackground);
                    }
                </style>
            </head>
            <body class="vscode-body 'scrollBeyondLastLine' 'wordWrap' 'showEditorSelection'" style="tab-size:4">
                ${body}
                <div class="ask-ai-bar">
                    <button id="askAiDebug">Debug / Analyze with AI Assistant</button>
                </div>
                <script nonce="${nonce}">
                    const vscode = acquireVsCodeApi();
                    document.getElementById('askAiDebug').addEventListener('click', () => {
                        vscode.postMessage({ command: 'AskAssistantDebug' });
                    });
                </script>
            </body>
            </html>
        `;
    }

    protected async onDidReceiveMessage(message: { command?: string }): Promise<void> {
        if (message && message.command === "AskAssistantDebug") {
            await leetCodeWorkbenchProvider.openAssistantTab({
                mode: "debug",
                prompt: "Please analyze my latest test/submission result together with my current code, identify the root cause, and suggest a minimal fix.",
                autoSend: true,
            });
        }
    }

    protected onDidDisposeWebview(): void {
        super.onDidDisposeWebview();
    }

    private async showKeybindingsHint(): Promise<void> {
        await promptHintMessage(
            "hint.commandShortcut",
            'You can customize shortcut key bindings in File > Preferences > Keyboard Shortcuts with query "leetcode".',
            "Open Keybindings",
            (): Promise<any> => openKeybindingsEditor("leetcode solution"),
        );
    }

    private parseResult(raw: string): IResult {
        raw = raw.concat("  √ "); // Append a dummy sentinel to the end of raw string
        const regSplit: RegExp = /  [√×✔✘vx] ([^]+?)\n(?=  [√×✔✘vx] )/g;
        const regKeyVal: RegExp = /(.+?): ([^]*)/;
        const result: IResult = { messages: [] };
        let entry: RegExpExecArray | null;
        do {
            entry = regSplit.exec(raw);
            if (!entry) {
                continue;
            }
            const kvMatch: RegExpExecArray | null = regKeyVal.exec(entry[1]);
            if (kvMatch) {
                const [key, value] = kvMatch.slice(1);
                if (value) { // Do not show empty string
                    if (!result[key]) {
                        result[key] = [];
                    }
                    result[key].push(value);
                }
            } else {
                result.messages.push(entry[1]);
            }
        } while (entry);
        return result;
    }
}

interface IResult {
    [key: string]: string[];
    messages: string[];
}

export const leetCodeSubmissionProvider: LeetCodeSubmissionProvider = new LeetCodeSubmissionProvider();
