# LeetCode AI Assistant

> LeetCode AI Assistant for VS Code: a unified two-column workbench and an OpenAI-compatible AI coding assistant.

LeetCode AI Assistant is a standalone open-source VS Code extension that combines a unified two-column workbench with a context-aware, OpenAI-compatible AI coding assistant beside your native editor.

## Features

### 1. Unified Two-Column Workbench (`leetcode.unifiedWorkspace`)
Click any problem in the **Problems** explorer to open a clean two-column layout in one step (no extra `Code Now` click or overlapping tabs):

- **Left Column (Full-Height Workbench)**: Switch seamlessly between **`Problem`**, **`AI Assistant`**, and **`Result`** tabs with quick **`Test`**, **`Submit`**, and **`Sidebar`** toggle buttons. Switching problems updates the workbench in place.
- **Right Column (Native VS Code Editor)**: Opens your solution file with full native language support (`rust-analyzer`, Pylance, clangd, TypeScript LSP, diagnostics, formatting, and keybindings).

### 2. Built-In AI Coding Assistant (OpenAI-Compatible)
Ask questions whenever you get stuck without leaving VS Code:

- **Three Switchable Coaching Modes**:
  - **Hint (Default)**: Spoiler-free coach mode — gives targeted next-step clues and a guiding question without revealing the full solution by default.
  - **Debug**: Automatically inspects your editor code, highlighted selection, and latest Test/Submit failure output to pinpoint logic bugs, edge cases, and complexity bottlenecks.
  - **Explain**: Walks through the intuition from brute force to optimal approach, analyzes time/space complexity, and provides a clean reference implementation.
- **Automatic Context Awareness**: Reads the current problem description, active solution file, selected lines, and latest Test/Submit output (with a toggleable **Include code** switch and per-problem chat sessions).
- **One-Click Debug from Test Results**: Failed test and submission outputs appear inside the **Result** tab with a **Debug This Result with AI** button.
- **Streaming & Reasoning Support**: Real-time SSE token streaming (with **Stop** cancellation), collapsible reasoning blocks for reasoning models (`reasoning_content`), syntax-highlighted code blocks, and one-click **Copy** / **Insert into Editor**.
- **Works with Any OpenAI-Compatible Provider**: Built-in setup wizard (`LeetCode: Configure AI Assistant`) with presets for **OpenAI**, **DeepSeek**, **OpenRouter**, **Groq**, **Qwen (DashScope)**, **Zhipu GLM**, **Moonshot / Kimi**, **iFlytek Spark**, **Local Ollama** (no API key required), and custom endpoints. API keys are stored securely via VS Code `SecretStorage`.

## Requirements

- [VS Code 1.57.0+](https://code.visualstudio.com/)
- [Node.js 16+](https://nodejs.org/) available in your `PATH` (or configured via `leetcode.nodePath`)

## Quick Start (Run From Source)

```bash
git clone https://github.com/zzzeal2026/leetcode-ai-assistant.git
cd leetcode-ai-assistant
npm install
npm run compile
```

1. Open the repository folder in VS Code and press **`F5`** to launch the Extension Development Host.
2. Open the **LeetCode** view in the Activity Bar, switch endpoint (`leetcode.com` or `leetcode.cn`) if needed, and sign in.
3. Click any problem in **Problems** to launch the two-column workbench.
4. Click the **`AI Assistant`** tab (or **`Ask AI`** CodeLens above `@lc code=end`) and click **`Configure`** to select your AI provider and enter your API key.

## Build a `.vsix` Package

To install the extension permanently into your daily VS Code without pressing `F5`:

```bash
npx @vscode/vsce package
code --install-extension leetcode-ai-assistant-*.vsix
```

## Development & Tests

```bash
# Compile TypeScript
npm run compile

# Run TSLint
npm run lint

# Run AI assistant unit & local streaming tests
npm run test:assistant
```

## Configuration

### AI Assistant & Workbench Settings

| Setting | Description | Default |
| --- | --- | --- |
| `leetcode.unifiedWorkspace` | Open problems in the unified two-column layout (left workbench with Problem / AI Assistant / Result tabs + right native editor). | `true` |
| `leetcode.assistant.baseUrl` | OpenAI-compatible API Base URL (e.g. OpenAI, DeepSeek, OpenRouter, Groq, Qwen, or `http://localhost:11434/v1` for Ollama). | `"https://api.openai.com/v1"` |
| `leetcode.assistant.model` | Model name sent to `/chat/completions`. | `"gpt-4o-mini"` |
| `leetcode.assistant.apiKey` | Optional fallback API key. Prefer running **`LeetCode: Configure AI Assistant`** to store keys securely in VS Code `SecretStorage`. | `""` |
| `leetcode.assistant.defaultMode` | Default coaching mode for new conversations (`hint`, `debug`, or `explain`). | `"hint"` |
| `leetcode.assistant.temperature` | Sampling temperature (`0`–`2`). | `0.4` |
| `leetcode.assistant.maxHistoryMessages` | Maximum recent chat messages kept in context per problem (`2`–`40`). | `12` |
| `leetcode.assistant.systemPromptExtra` | Optional custom instructions appended to the system prompt. | `""` |
| `leetcode.assistant.timeoutMs` | Request timeout in milliseconds (`5000`–`300000`). | `60000` |

### Core LeetCode Settings

| Setting | Description | Default |
| --- | --- | --- |
| `leetcode.endpoint` | Active LeetCode endpoint (`leetcode` or `leetcode-cn`). | `"leetcode"` |
| `leetcode.defaultLanguage` | Default programming language for problem templates. | `N/A` |
| `leetcode.workspaceFolder` | Directory to store problem files. | `""` |
| `leetcode.editor.shortcuts` | Editor CodeLens shortcuts (`submit`, `test`, `star`, `solution`, `description`, `assistant`). | `["submit", "test", "assistant"]` |
| `leetcode.hideSolved` | Hide solved problems in the explorer tree. | `false` |
| `leetcode.useEndpointTranslation` | Use endpoint translation when available. | `true` |
| `leetcode.nodePath` | Custom path to the Node.js executable. | `"node"` |
| `leetcode.useWsl` | Use Windows Subsystem for Linux. | `false` |

## License & Acknowledgements

Licensed under the [MIT License](LICENSE).

This project builds on and improves the original [vscode-leetcode](https://github.com/LeetCode-OpenSource/vscode-leetcode) project by [LeetCode-OpenSource](https://github.com/LeetCode-OpenSource). It also builds on [@skygragon](https://github.com/skygragon)'s [leetcode-cli](https://github.com/skygragon/leetcode-cli).
