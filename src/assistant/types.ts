// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

export type AssistantMode = "hint" | "debug" | "explain";

export type ChatRole = "system" | "user" | "assistant";

export interface IChatMessage {
    id: string;
    role: ChatRole;
    content: string;
    reasoning?: string;
    mode?: AssistantMode;
    isError?: boolean;
    timestamp: number;
}

export interface IOpenAiMessage {
    role: ChatRole;
    content: string;
}

export interface IAssistantConfig {
    baseUrl: string;
    apiKey: string;
    model: string;
    defaultMode: AssistantMode;
    temperature: number;
    maxHistoryMessages: number;
    systemPromptExtra: string;
    timeoutMs: number;
}

export interface IAssistantPreset {
    id: string;
    label: string;
    description: string;
    baseUrl: string;
    defaultModel: string;
    requiresApiKey: boolean;
}

export interface IProblemContext {
    problemId?: string;
    problemName?: string;
    difficulty?: string;
    tags?: string[];
    language?: string;
    filePath?: string;
    description?: string;
    code?: string;
    selectedCode?: string;
    latestTestResult?: string;
    latestTestTimestamp?: number;
}

export interface IAssistantSession {
    sessionKey: string;
    mode: AssistantMode;
    messages: IChatMessage[];
}

export interface IOpenAiStreamCallbacks {
    onDelta?: (contentDelta: string, reasoningDelta?: string) => void;
}

export interface IChatCompletionResult {
    content: string;
    reasoning: string;
    aborted: boolean;
}
