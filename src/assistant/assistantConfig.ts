// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

import * as vscode from "vscode";
import { isLocalEndpoint } from "./openAiClient";
import { AssistantMode, IAssistantConfig, IAssistantPreset } from "./types";

const API_KEY_SECRET_STORAGE_KEY: string = "leetcode.assistant.apiKey";

export const ASSISTANT_PRESETS: IAssistantPreset[] = [
    {
        id: "openai",
        label: "OpenAI",
        description: "https://api.openai.com/v1 · gpt-4o-mini",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4o-mini",
        requiresApiKey: true,
    },
    {
        id: "deepseek",
        label: "DeepSeek",
        description: "https://api.deepseek.com/v1 · deepseek-chat",
        baseUrl: "https://api.deepseek.com/v1",
        defaultModel: "deepseek-chat",
        requiresApiKey: true,
    },
    {
        id: "openrouter",
        label: "OpenRouter",
        description: "https://openrouter.ai/api/v1 · openai/gpt-4o-mini",
        baseUrl: "https://openrouter.ai/api/v1",
        defaultModel: "openai/gpt-4o-mini",
        requiresApiKey: true,
    },
    {
        id: "groq",
        label: "Groq",
        description: "https://api.groq.com/openai/v1 · llama-3.3-70b-versatile",
        baseUrl: "https://api.groq.com/openai/v1",
        defaultModel: "llama-3.3-70b-versatile",
        requiresApiKey: true,
    },
    {
        id: "qwen",
        label: "Qwen (Alibaba DashScope Compatible)",
        description: "https://dashscope.aliyuncs.com/compatible-mode/v1 · qwen-plus",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        defaultModel: "qwen-plus",
        requiresApiKey: true,
    },
    {
        id: "zhipu",
        label: "Zhipu GLM",
        description: "https://open.bigmodel.cn/api/paas/v4 · glm-4-plus",
        baseUrl: "https://open.bigmodel.cn/api/paas/v4",
        defaultModel: "glm-4-plus",
        requiresApiKey: true,
    },
    {
        id: "moonshot",
        label: "Moonshot / Kimi",
        description: "https://api.moonshot.cn/v1 · moonshot-v1-8k",
        baseUrl: "https://api.moonshot.cn/v1",
        defaultModel: "moonshot-v1-8k",
        requiresApiKey: true,
    },
    {
        id: "spark",
        label: "iFlytek Spark (OpenAI Compatible)",
        description: "https://spark-api-open.xf-yun.com/v1 · generalv3.5",
        baseUrl: "https://spark-api-open.xf-yun.com/v1",
        defaultModel: "generalv3.5",
        requiresApiKey: true,
    },
    {
        id: "ollama",
        label: "Local Ollama (No API Key Required)",
        description: "http://localhost:11434/v1 · qwen2.5-coder:7b",
        baseUrl: "http://localhost:11434/v1",
        defaultModel: "qwen2.5-coder:7b",
        requiresApiKey: false,
    },
    {
        id: "custom",
        label: "Custom OpenAI-Compatible Endpoint...",
        description: "Enter Base URL, Model, and API Key manually",
        baseUrl: "",
        defaultModel: "",
        requiresApiKey: true,
    },
];

export { isLocalEndpoint };

class AssistantConfigManager {
    private secrets: vscode.SecretStorage | undefined;

    public initialize(context: vscode.ExtensionContext): void {
        this.secrets = context.secrets;
    }

    public async getConfig(): Promise<IAssistantConfig> {
        const cfg: vscode.WorkspaceConfiguration = vscode.workspace.getConfiguration("leetcode.assistant");
        const baseUrl: string = cfg.get<string>("baseUrl", "https://api.openai.com/v1").trim();
        const model: string = cfg.get<string>("model", "gpt-4o-mini").trim();
        const defaultMode: AssistantMode = this.normalizeMode(cfg.get<string>("defaultMode", "hint"));
        const temperature: number = cfg.get<number>("temperature", 0.4);
        const maxHistoryMessages: number = cfg.get<number>("maxHistoryMessages", 12);
        const systemPromptExtra: string = cfg.get<string>("systemPromptExtra", "");
        const timeoutMs: number = cfg.get<number>("timeoutMs", 60000);

        let apiKey: string = "";
        if (this.secrets) {
            apiKey = (await this.secrets.get(API_KEY_SECRET_STORAGE_KEY)) || "";
        }
        if (!apiKey) {
            apiKey = cfg.get<string>("apiKey", "").trim();
        }

        return {
            baseUrl,
            apiKey,
            model,
            defaultMode,
            temperature,
            maxHistoryMessages,
            systemPromptExtra,
            timeoutMs,
        };
    }

    public async isReady(): Promise<{ ready: boolean; reason?: string; config: IAssistantConfig }> {
        const config: IAssistantConfig = await this.getConfig();
        if (!config.baseUrl) {
            return { ready: false, reason: "API Base URL is not configured", config };
        }
        if (!config.model) {
            return { ready: false, reason: "Model name is not configured", config };
        }
        if (!config.apiKey && !isLocalEndpoint(config.baseUrl)) {
            return { ready: false, reason: "API key is not configured (optional for local Ollama)", config };
        }
        return { ready: true, config };
    }

    public async saveApiKey(apiKey: string): Promise<void> {
        if (this.secrets) {
            if (apiKey.trim()) {
                await this.secrets.store(API_KEY_SECRET_STORAGE_KEY, apiKey.trim());
            } else {
                await this.secrets.delete(API_KEY_SECRET_STORAGE_KEY);
            }
        }
    }

    public async configureInteractive(): Promise<boolean> {
        const current: IAssistantConfig = await this.getConfig();
        const picks: Array<vscode.QuickPickItem & { preset: IAssistantPreset }> = ASSISTANT_PRESETS.map((item: IAssistantPreset) => ({
            label: item.label,
            description: item.description,
            preset: item,
        }));

        const chosen: (vscode.QuickPickItem & { preset: IAssistantPreset }) | undefined = await vscode.window.showQuickPick(picks, {
            placeHolder: "Select an AI provider preset (supports any OpenAI-compatible endpoint)",
            ignoreFocusOut: true,
        });
        if (!chosen) {
            return false;
        }

        const preset: IAssistantPreset = chosen.preset;
        const baseUrlInput: string | undefined = await vscode.window.showInputBox({
            prompt: "Step 1/3: Confirm or enter the OpenAI-compatible API Base URL",
            value: preset.baseUrl || current.baseUrl || "https://api.openai.com/v1",
            placeHolder: "e.g. https://api.openai.com/v1",
            ignoreFocusOut: true,
            validateInput: (val: string): string | undefined => {
                const v: string = val.trim();
                if (!v) {
                    return "Base URL cannot be empty";
                }
                if (!/^https?:\/\//i.test(v)) {
                    return "Base URL must start with http:// or https://";
                }
                return undefined;
            },
        });
        if (baseUrlInput === undefined) {
            return false;
        }

        const modelInput: string | undefined = await vscode.window.showInputBox({
            prompt: "Step 2/3: Confirm or enter the Model name",
            value: preset.defaultModel || current.model || "gpt-4o-mini",
            placeHolder: "e.g. gpt-4o-mini / deepseek-chat / qwen-plus",
            ignoreFocusOut: true,
            validateInput: (val: string): string | undefined => val.trim() ? undefined : "Model name cannot be empty",
        });
        if (modelInput === undefined) {
            return false;
        }

        const isLocal: boolean = isLocalEndpoint(baseUrlInput);
        const apiKeyPrompt: string = isLocal
            ? "Step 3/3: Enter API Key (press Enter to leave empty for local servers; stored securely in VS Code SecretStorage)"
            : current.apiKey
                ? "Step 3/3: Enter a new API Key (press Enter to keep your existing key; stored securely in VS Code SecretStorage)"
                : "Step 3/3: Enter your API Key (stored securely in VS Code SecretStorage)";

        const apiKeyInput: string | undefined = await vscode.window.showInputBox({
            prompt: apiKeyPrompt,
            password: true,
            placeHolder: isLocal ? "Optional for local endpoints" : "sk-...",
            ignoreFocusOut: true,
            validateInput: (val: string): string | undefined => {
                if (!isLocal && !val.trim() && !current.apiKey) {
                    return "API Key is required for remote endpoints";
                }
                return undefined;
            },
        });
        if (apiKeyInput === undefined) {
            return false;
        }

        const cfg: vscode.WorkspaceConfiguration = vscode.workspace.getConfiguration("leetcode.assistant");
        await cfg.update("baseUrl", baseUrlInput.trim(), vscode.ConfigurationTarget.Global);
        await cfg.update("model", modelInput.trim(), vscode.ConfigurationTarget.Global);

        if (apiKeyInput.trim()) {
            await this.saveApiKey(apiKeyInput.trim());
        } else if (isLocal) {
            await this.saveApiKey("");
        }

        vscode.window.showInformationMessage(`AI Assistant configured: ${modelInput.trim()} (${baseUrlInput.trim()})`);
        return true;
    }

    private normalizeMode(raw: string): AssistantMode {
        if (raw === "debug" || raw === "explain" || raw === "hint") {
            return raw;
        }
        return "hint";
    }
}

export const assistantConfig: AssistantConfigManager = new AssistantConfigManager();
