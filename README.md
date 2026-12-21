# LeetCode AI Assistant

> LeetCode AI Assistant for VS Code: a unified two-column workbench and an OpenAI-compatible AI coding assistant.

LeetCode AI Assistant is a standalone open-source VS Code extension that combines a unified two-column workbench with a context-aware, OpenAI-compatible AI coding assistant beside your native editor.

![LeetCode AI Assistant workbench showing the LeetCode problem list, AI Hint response, and native code editor](docs/assets/leetcode-ai-assistant-workbench.png)

## Install with an AI Coding Agent

Copy and paste this prompt into an AI coding agent that can run terminal commands and guide you in VS Code:

```text
Install and configure the LeetCode AI Assistant VS Code extension on this machine.

1. Check the prerequisites: Git (`git --version`), Node.js 20+ (`node --version`), npm (`npm --version`), and the VS Code `code` CLI (`code --version`). If `code` is missing, follow the CLI troubleshooting at the end before continuing.
2. Clone https://github.com/zzzeal2026/leetcode-ai-assistant.git and enter the repository folder (`cd leetcode-ai-assistant`).
3. Install dependencies with `npm install`.
4. Compile and verify the extension with `npm run compile`, `npm run lint`, and `npm run test:assistant` (expect 14/14 passing).
5. Package the VSIX with `npx @vscode/vsce package` (the README packaging command; `npm run build` runs `vsce package` and requires `vsce` on PATH). Version `0.18.4` produces `leetcode-ai-assistant-0.18.4.vsix`.
6. Install the VSIX with `code --install-extension leetcode-ai-assistant-0.18.4.vsix` (if packaging produced another version, use that generated `leetcode-ai-assistant-<version>.vsix` file). Confirm `code --list-extensions --show-versions` lists `zzzeal2026.leetcode-ai-assistant@0.18.4`, and ensure `zzzeal2026.leetcode-ai-assistant` is installed and enabled in VS Code's Extensions view.
7. Open VS Code and run `LeetCode: Configure AI Assistant` from the Command Palette (or click Configure in the AI Assistant tab). Help me choose my OpenAI-compatible provider preset or Custom OpenAI-Compatible Endpoint, then confirm the API Base URL (`leetcode.assistant.baseUrl`; default `https://api.openai.com/v1`) and model (`leetcode.assistant.model`; default `gpt-4o-mini`). If configuring manually in Settings, set only those two user settings.
8. At the password-masked Step 3/3 prompt, let me enter the API key directly so the extension stores it in VS Code SecretStorage. Do not ask me to paste the API key into chat or a terminal command. Do not print, commit, log, echo, or persist the key yourself, and do not write `leetcode.assistant.apiKey` or any other plaintext API key to settings or repository files. Prefer the extension's SecretStorage/setup flow over plaintext settings.
9. Run a smoke test: open the LeetCode view in the Activity Bar, sign in if needed, open a problem in the two-column workbench, switch to the AI Assistant tab, select Hint mode, and ask for a spoiler-free hint. Confirm the Hint response streams successfully and report any failure without exposing the API key.

Troubleshooting: If `code` is not recognized, verify that VS Code is installed, add its CLI to PATH, reopen the terminal, and rerun `code --version`. On macOS, run "Shell Command: Install 'code' command in PATH" from the Command Palette. On Windows, the CLI is usually `%LOCALAPPDATA%\Programs\Microsoft VS Code\bin\code.cmd`. On Linux, use the `bin/code` script from your VS Code installation or invoke the CLI by its full path. If packaging fails, confirm Node.js 20+, rerun `npm install`, and resolve the reported error before retrying `npx @vscode/vsce package`.
```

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
