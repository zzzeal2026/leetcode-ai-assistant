// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

import * as path from "path";
import * as vscode from "vscode";
import { explorerNodeManager } from "../explorer/explorerNodeManager";
import { LeetCodeNode } from "../explorer/LeetCodeNode";
import { leetCodeChannel } from "../leetCodeChannel";
import { leetCodeExecutor } from "../leetCodeExecutor";
import { IProblem } from "../shared";
import * as settingUtils from "../utils/settingUtils";
import { extractCommentDescription, extractDescriptionBody, parseLeetCodeHeader } from "./promptBuilder";
import { IProblemContext } from "./types";

interface ICachedProblemDescription {
    description: string;
    rawDescString: string;
    node?: IProblem;
}

interface ICachedSubmissionResult {
    rawResult: string;
    timestamp: number;
    problemId?: string;
    filePath?: string;
}

const SUBMISSION_CONTEXT_TTL_MS: number = 30 * 60 * 1000;

class AssistantContextManager implements vscode.Disposable {
    private disposables: vscode.Disposable[] = [];
    private lastActiveEditor: vscode.TextEditor | undefined;
    private lastSelectionSummary: string = "";
    private lastPreviewedNode: IProblem | undefined;
    private descriptionCache: Map<string, ICachedProblemDescription> = new Map<string, ICachedProblemDescription>();
    private failedDescriptionIds: Set<string> = new Set<string>();
    private submissionByProblemId: Map<string, ICachedSubmissionResult> = new Map<string, ICachedSubmissionResult>();
    private latestSubmission: ICachedSubmissionResult | undefined;
    private onDidChangeContextEmitter: vscode.EventEmitter<void> = new vscode.EventEmitter<void>();

    public get onDidChangeContext(): vscode.Event<void> {
        return this.onDidChangeContextEmitter.event;
    }

    public initialize(_context: vscode.ExtensionContext): void {
        if (this.isTrackableEditor(vscode.window.activeTextEditor)) {
            this.lastActiveEditor = vscode.window.activeTextEditor;
        }

        this.disposables.push(
            vscode.window.onDidChangeActiveTextEditor((editor: vscode.TextEditor | undefined) => {
                if (this.isTrackableEditor(editor)) {
                    this.lastActiveEditor = editor;
                    this.lastSelectionSummary = this.computeSelectionSummary(editor);
                    this.onDidChangeContextEmitter.fire();
                }
            }),
            vscode.window.onDidChangeTextEditorSelection((event: vscode.TextEditorSelectionChangeEvent) => {
                if (this.isTrackableEditor(event.textEditor)) {
                    this.lastActiveEditor = event.textEditor;
                    const summary: string = this.computeSelectionSummary(event.textEditor);
                    if (summary !== this.lastSelectionSummary) {
                        this.lastSelectionSummary = summary;
                        this.onDidChangeContextEmitter.fire();
                    }
                }
            }),
            vscode.workspace.onDidCloseTextDocument((doc: vscode.TextDocument) => {
                if (this.lastActiveEditor && this.lastActiveEditor.document === doc) {
                    this.lastActiveEditor = undefined;
                    this.onDidChangeContextEmitter.fire();
                }
            }),
        );
    }

    public recordProblemDescription(node: IProblem, descString: string): void {
        if (!node || !node.id) {
            return;
        }
        const cleaned: string = extractDescriptionBody(descString);
        this.descriptionCache.set(node.id, {
            description: cleaned,
            rawDescString: descString,
            node,
        });
        this.failedDescriptionIds.delete(node.id);
        this.lastPreviewedNode = node;
        this.onDidChangeContextEmitter.fire();
    }

    public getCachedRawDescription(problemId: string): { rawDescString: string; node?: IProblem } | undefined {
        const cached: ICachedProblemDescription | undefined = this.descriptionCache.get(problemId);
        if (!cached) {
            return undefined;
        }
        return {
            rawDescString: cached.rawDescString,
            node: cached.node,
        };
    }

    public recordSubmissionResult(rawResult: string, filePath?: string): void {
        if (!rawResult || !rawResult.trim()) {
            return;
        }
        let problemId: string | undefined;
        const resolvedFilePath: string | undefined = filePath || (this.getActiveTrackableEditor()?.document.uri.fsPath);
        if (resolvedFilePath) {
            problemId = this.resolveProblemIdFromOpenDocuments(resolvedFilePath);
        }
        const entry: ICachedSubmissionResult = {
            rawResult,
            timestamp: Date.now(),
            problemId,
            filePath: resolvedFilePath,
        };
        this.latestSubmission = entry;
        if (problemId) {
            this.submissionByProblemId.set(problemId, entry);
        }
        this.onDidChangeContextEmitter.fire();
    }

    public getTrackedEditor(): vscode.TextEditor | undefined {
        return this.getActiveTrackableEditor();
    }

    public async collectContext(
        target?: LeetCodeNode | vscode.Uri,
        fetchDescriptionIfMissing: boolean = false,
    ): Promise<IProblemContext> {
        let editor: vscode.TextEditor | undefined = this.getActiveTrackableEditor();
        let document: vscode.TextDocument | undefined = editor ? editor.document : undefined;
        let explicitNode: IProblem | undefined;

        if (target instanceof LeetCodeNode) {
            explicitNode = target;
            this.lastPreviewedNode = target;
        } else if (target instanceof vscode.Uri) {
            try {
                document = await vscode.workspace.openTextDocument(target);
                if (!editor || editor.document.uri.fsPath !== target.fsPath) {
                    const matchedEditor: vscode.TextEditor | undefined = vscode.window.visibleTextEditors.find(
                        (e: vscode.TextEditor) => e.document.uri.fsPath === target.fsPath,
                    );
                    editor = matchedEditor;
                }
            } catch (_err) {
                // Fall back to tracked editor if target URI cannot be opened.
            }
        }

        const context: IProblemContext = {};

        if (document && !document.isClosed) {
            const fullText: string = document.getText();
            const parsedHeader = parseLeetCodeHeader(fullText);
            const fileId: string | undefined = parsedHeader.id || this.extractIdFromFileName(document.uri.fsPath);
            const matchesExplicitNode: boolean = !explicitNode || !fileId || fileId === explicitNode.id;

            if (matchesExplicitNode) {
                context.filePath = document.uri.fsPath;
                context.code = fullText;
                context.language = parsedHeader.lang || document.languageId;
                if (fileId) {
                    context.problemId = fileId;
                }
                if (editor && editor.document === document && editor.selection && !editor.selection.isEmpty) {
                    const selected: string = document.getText(editor.selection);
                    if (selected.trim()) {
                        context.selectedCode = selected;
                    }
                }
            }
        }

        const resolvedNode: IProblem | undefined = explicitNode
            || (context.problemId ? explorerNodeManager.getNodeById(context.problemId) : undefined)
            || (context.problemId ? this.descriptionCache.get(context.problemId)?.node : undefined)
            || (!context.code ? this.lastPreviewedNode : undefined);

        if (resolvedNode) {
            context.problemId = context.problemId || resolvedNode.id;
            context.problemName = resolvedNode.name;
            context.difficulty = resolvedNode.difficulty;
            context.tags = resolvedNode.tags;
        }

        if (context.problemId) {
            const cached: ICachedProblemDescription | undefined = this.descriptionCache.get(context.problemId);
            if (cached && cached.description) {
                context.description = cached.description;
            } else if (context.code) {
                const commentDesc: string | undefined = extractCommentDescription(context.code);
                if (commentDesc) {
                    context.description = commentDesc;
                }
            }

            if (!context.description && fetchDescriptionIfMissing && !this.failedDescriptionIds.has(context.problemId)) {
                const fetched: string | undefined = await this.tryFetchDescription(context.problemId, resolvedNode);
                if (fetched) {
                    context.description = fetched;
                }
            }
        }

        const submission: ICachedSubmissionResult | undefined = this.resolveRelevantSubmission(context.problemId, context.filePath);
        if (submission) {
            context.latestTestResult = submission.rawResult;
            context.latestTestTimestamp = submission.timestamp;
        }

        return context;
    }

    public getSessionKey(context: IProblemContext): string {
        if (context.problemId) {
            return `problem:${context.problemId}`;
        }
        if (context.filePath) {
            return `file:${context.filePath}`;
        }
        return "general";
    }

    public dispose(): void {
        for (const d of this.disposables) {
            d.dispose();
        }
        this.disposables = [];
        this.onDidChangeContextEmitter.dispose();
    }

    private computeSelectionSummary(editor: vscode.TextEditor): string {
        if (!editor.selection || editor.selection.isEmpty) {
            return `${editor.document.uri.fsPath}:empty`;
        }
        const selected: string = editor.document.getText(editor.selection);
        const lines: number = selected.trim() ? selected.split(/\r?\n/).length : 0;
        return `${editor.document.uri.fsPath}:lines=${lines}`;
    }

    private isTrackableEditor(editor: vscode.TextEditor | undefined): editor is vscode.TextEditor {
        if (!editor || editor.document.isClosed) {
            return false;
        }
        const scheme: string = editor.document.uri.scheme;
        return scheme === "file" || scheme === "untitled";
    }

    private getActiveTrackableEditor(): vscode.TextEditor | undefined {
        if (this.isTrackableEditor(vscode.window.activeTextEditor)) {
            this.lastActiveEditor = vscode.window.activeTextEditor;
            return this.lastActiveEditor;
        }
        if (this.isTrackableEditor(this.lastActiveEditor)) {
            return this.lastActiveEditor;
        }
        return undefined;
    }

    private resolveProblemIdFromOpenDocuments(fsPath: string): string | undefined {
        const doc: vscode.TextDocument | undefined = vscode.workspace.textDocuments.find(
            (d: vscode.TextDocument) => d.uri.fsPath === fsPath,
        );
        if (doc) {
            const parsed = parseLeetCodeHeader(doc.getText());
            if (parsed.id) {
                return parsed.id;
            }
        }
        return this.extractIdFromFileName(fsPath);
    }

    private extractIdFromFileName(fsPath: string): string | undefined {
        const base: string = path.basename(fsPath);
        const match: RegExpMatchArray | null = base.match(/^(\d+)[.\-_]/);
        return match ? match[1] : undefined;
    }

    private resolveRelevantSubmission(problemId?: string, filePath?: string): ICachedSubmissionResult | undefined {
        const now: number = Date.now();
        if (problemId) {
            const byId: ICachedSubmissionResult | undefined = this.submissionByProblemId.get(problemId);
            if (byId && now - byId.timestamp <= SUBMISSION_CONTEXT_TTL_MS) {
                return byId;
            }
        }
        if (this.latestSubmission && now - this.latestSubmission.timestamp <= SUBMISSION_CONTEXT_TTL_MS) {
            if (!problemId || !this.latestSubmission.problemId || this.latestSubmission.problemId === problemId) {
                if (!filePath || !this.latestSubmission.filePath || this.latestSubmission.filePath === filePath) {
                    return this.latestSubmission;
                }
            }
        }
        return undefined;
    }

    private async tryFetchDescription(problemId: string, node?: IProblem): Promise<string | undefined> {
        try {
            const needTranslation: boolean = settingUtils.shouldUseEndpointTranslation();
            const descString: string = await leetCodeExecutor.getDescription(problemId, needTranslation);
            const cleaned: string = extractDescriptionBody(descString);
            if (cleaned) {
                this.descriptionCache.set(problemId, {
                    description: cleaned,
                    rawDescString: descString,
                    node,
                });
                return cleaned;
            }
        } catch (error) {
            this.failedDescriptionIds.add(problemId);
            leetCodeChannel.appendLine(`[Assistant] Failed to fetch description for #${problemId}: ${error}`);
        }
        return undefined;
    }
}

export const assistantContextManager: AssistantContextManager = new AssistantContextManager();
