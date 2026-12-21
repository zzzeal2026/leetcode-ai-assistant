// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as http from "http";
import {
    extractApiErrorMessage,
    isLocalEndpoint,
    normalizeChatCompletionsUrl,
    parseSseChunk,
    streamChatCompletion,
} from "../src/assistant/openAiClient";
import {
    buildRequestMessages,
    buildSystemPrompt,
    extractCommentDescription,
    extractDescriptionBody,
    parseLeetCodeHeader,
    stripHtmlToText,
} from "../src/assistant/promptBuilder";
import { IChatMessage, IProblemContext } from "../src/assistant/types";
import { parseProblemDescription, parseSubmissionResult } from "../src/assistant/workbenchParsers";

interface ITestCase {
    name: string;
    fn: () => Promise<void> | void;
}

const tests: ITestCase[] = [];

function test(name: string, fn: () => Promise<void> | void): void {
    tests.push({ name, fn });
}

test("parseLeetCodeHeader extracts id and lang from @lc header", () => {
    const pyCode: string = "# @lc app=leetcode.cn id=1 lang=python3\nclass Solution:\n    pass\n";
    assert.deepStrictEqual(parseLeetCodeHeader(pyCode), { id: "1", lang: "python3" });

    const cppCode: string = "/*\n * @lc app=leetcode id=146 lang=cpp\n */\n";
    assert.deepStrictEqual(parseLeetCodeHeader(cppCode), { id: "146", lang: "cpp" });

    assert.deepStrictEqual(parseLeetCodeHeader("const x = 1;"), {});
});

test("stripHtmlToText and extractDescriptionBody clean HTML and CLI metadata header", () => {
    const rawHtml: string = "<p>Given <code>nums</code> with n &le; 10<sup>5</sup>.</p><pre>Input: [1,2]</pre>";
    const cleaned: string = stripHtmlToText(rawHtml);
    assert.ok(cleaned.indexOf("n <= 10^5") >= 0);
    assert.ok(cleaned.indexOf("<p>") < 0);
    assert.ok(cleaned.indexOf("Input: [1,2]") >= 0);

    const cliLines: string[] = [
        "[1] Two Sum",
        "",
        "https://leetcode.com/problems/two-sum/description/",
        "",
        "* algorithms",
        "* Easy (52.00%)",
        "* Likes: 100",
        "* Dislikes: 10",
        "* Total Accepted: 1M",
        "* Total Submissions: 2M",
        "* Testcase Example: '[2,7,11,15]\\n9'",
        "",
        "line12",
        "line13",
        "line14",
        "line15",
        "<p>Find two numbers that add up to target.</p>",
    ];
    const body: string = extractDescriptionBody(cliLines.join("\n"));
    assert.strictEqual(body, "Find two numbers that add up to target.");
});

test("parseProblemDescription parses metadata and wraps pre blocks cleanly", () => {
    const cliLines: string[] = [
        "[1] Two Sum",
        "",
        "https://leetcode.com/problems/two-sum/description/",
        "",
        "",
        "",
        "",
        "",
        "* algorithms",
        "* Easy (55.29%)",
        "* Likes: 21567",
        "* Dislikes: -",
        "",
        "",
        "",
        "",
        "<p>Given an array of integers nums.</p><pre>Input: [2,7]</pre>",
    ];
    const parsed = parseProblemDescription(cliLines.join("\n"), {
        id: "1",
        name: "Two Sum",
        difficulty: "Easy",
        passRate: "55.29%",
        isFavorite: false,
        locked: false,
        state: 3,
        tags: ["array", "hash-table"],
        companies: ["google"],
    });
    assert.strictEqual(parsed.id, "1");
    assert.strictEqual(parsed.title, "Two Sum");
    assert.strictEqual(parsed.category, "algorithms");
    assert.strictEqual(parsed.difficulty, "Easy (55.29%)");
    assert.strictEqual(parsed.likes, "21567");
    assert.ok(parsed.bodyHtml.indexOf("<pre><code>Input: [2,7]</code></pre>") >= 0);
});

test("parseSubmissionResult extracts status, messages and structured sections", () => {
    const rawFailed: string = [
        "  × Wrong Answer",
        "  × 1/3 cases passed (N/A)",
        "  × testcase: [3,3]\\n6",
        "  × answer: []",
        "  × expected_answer: [0,1]",
        "",
    ].join("\n");
    const failed = parseSubmissionResult(rawFailed, 1000);
    assert.strictEqual(failed.isAccepted, false);
    assert.strictEqual(failed.statusTitle, "Wrong Answer");
    assert.strictEqual(failed.messages.length, 1);
    assert.strictEqual(failed.sections.length, 3);
    assert.strictEqual(failed.sections[0].title, "testcase");
    assert.strictEqual(failed.sections[1].content, "[]");

    const rawAccepted: string = [
        "  √ Accepted",
        "  √ 63/63 cases passed (0 ms)",
        "",
    ].join("\n");
    const accepted = parseSubmissionResult(rawAccepted, 2000);
    assert.strictEqual(accepted.isAccepted, true);
    assert.strictEqual(accepted.statusTitle, "Accepted");
});

test("extractCommentDescription parses embedded comment description before @lc code=start", () => {
    const content: string = [
        "/*",
        " * @lc app=leetcode id=1 lang=cpp",
        " * [1] Two Sum",
        " * Given an array of integers nums and an integer target, return indices.",
        " */",
        "// @lc code=start",
        "class Solution {};",
    ].join("\n");
    const desc: string | undefined = extractCommentDescription(content);
    assert.ok(desc && desc.indexOf("Given an array of integers") >= 0);
});

test("buildSystemPrompt reflects mode rules and embeds full problem context", () => {
    const ctx: IProblemContext = {
        problemId: "1",
        problemName: "Two Sum",
        difficulty: "Easy",
        tags: ["array", "hash-table"],
        language: "rust",
        description: "Find two numbers adding up to target.",
        code: "fn two_sum(nums: Vec<i32>, target: i32) -> Vec<i32> { vec![] }",
        selectedCode: "vec![]",
        latestTestResult: "Wrong Answer: Expected [0,1], got []",
    };

    const hintPrompt: string = buildSystemPrompt("hint", ctx, "Prefer idiomatic Rust tips.");
    assert.ok(hintPrompt.indexOf("Do NOT provide a complete ready-to-submit solution by default") >= 0);
    assert.ok(hintPrompt.indexOf("Two Sum") >= 0);
    assert.ok(hintPrompt.indexOf("Wrong Answer") >= 0);
    assert.ok(hintPrompt.indexOf("Prefer idiomatic Rust tips.") >= 0);

    const debugPrompt: string = buildSystemPrompt("debug", ctx);
    assert.ok(debugPrompt.indexOf("## Current Mode: Debug") >= 0);

    const explainPrompt: string = buildSystemPrompt("explain", ctx);
    assert.ok(explainPrompt.indexOf("## Current Mode: Explain") >= 0);
});

test("buildRequestMessages applies sliding history window and skips error messages", () => {
    const history: IChatMessage[] = [
        { id: "1", role: "user", content: "q1", timestamp: 1 },
        { id: "2", role: "assistant", content: "a1", timestamp: 2 },
        { id: "3", role: "user", content: "q2", timestamp: 3 },
        { id: "4", role: "assistant", content: "Request failed: 401", isError: true, timestamp: 4 },
        { id: "5", role: "assistant", content: "a2", timestamp: 5 },
        { id: "6", role: "user", content: "q3", timestamp: 6 },
    ];
    const msgs = buildRequestMessages("hint", {}, history, 3);
    assert.strictEqual(msgs.length, 4);
    assert.strictEqual(msgs[0].role, "system");
    assert.strictEqual(msgs[1].content, "q2");
    assert.strictEqual(msgs[2].content, "a2");
    assert.strictEqual(msgs[3].content, "q3");
});

test("normalizeChatCompletionsUrl and isLocalEndpoint handle provider URL variations", () => {
    assert.strictEqual(
        normalizeChatCompletionsUrl("https://api.openai.com/v1/"),
        "https://api.openai.com/v1/chat/completions",
    );
    assert.strictEqual(
        normalizeChatCompletionsUrl("https://open.bigmodel.cn/api/paas/v4"),
        "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    );
    assert.strictEqual(
        normalizeChatCompletionsUrl("https://example.com/custom/chat/completions"),
        "https://example.com/custom/chat/completions",
    );
    assert.throws(() => normalizeChatCompletionsUrl("   "));

    assert.strictEqual(isLocalEndpoint("http://localhost:11434/v1"), true);
    assert.strictEqual(isLocalEndpoint("http://127.0.0.1:8000/v1"), true);
    assert.strictEqual(isLocalEndpoint("https://api.openai.com/v1"), false);
});

test("extractApiErrorMessage parses OpenAI error JSON and HTTP status codes", () => {
    const msg401: string = extractApiErrorMessage(401, JSON.stringify({ error: { message: "Incorrect API key" } }), "Unauthorized");
    assert.ok(msg401.indexOf("401") >= 0);
    assert.ok(msg401.indexOf("Incorrect API key") >= 0);

    const msg429: string = extractApiErrorMessage(429, "rate limited", "Too Many Requests");
    assert.ok(msg429.indexOf("429") >= 0);
});

test("parseSseChunk handles split frames, reasoning_content, comments and [DONE]", () => {
    let text: string = "";
    let reasoning: string = "";
    const onDelta = (c: string, r?: string): void => {
        text += c;
        if (r) {
            reasoning += r;
        }
    };

    const part1: string = ': keep-alive\ndata: {"choices":[{"delta":{"reasoning_content":"Think first"}}]}\ndata: {"choices":[{"delta":{"cont';
    const r1 = parseSseChunk(part1, onDelta);
    assert.strictEqual(r1.done, false);
    assert.strictEqual(reasoning, "Think first");
    assert.strictEqual(text, "");

    const part2: string = r1.remaining + 'ent":"Try a HashMap"}}]}\ndata: [DONE]\n';
    const r2 = parseSseChunk(part2, onDelta);
    assert.strictEqual(r2.done, true);
    assert.strictEqual(text, "Try a HashMap");
});

test("streamChatCompletion streams multi-byte UTF-8 chunks split across packet boundaries", async () => {
    let receivedAuth: string = "";
    let receivedModel: string = "";

    const server: http.Server = http.createServer((req: http.IncomingMessage, res: http.ServerResponse) => {
        receivedAuth = String(req.headers["authorization"] || "");
        let body: string = "";
        req.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
        req.on("end", () => {
            const parsed: any = JSON.parse(body);
            receivedModel = parsed.model;
            res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });

            // Split a 3-byte UTF-8 symbol (check mark) across two separate buffers.
            const sseLine: Buffer = Buffer.from(
                'data: {"choices":[{"delta":{"reasoning_content":"Step 1","content":"Use O(n) \u2713"}}]}\n\n',
                "utf8",
            );
            const splitPoint: number = sseLine.indexOf(Buffer.from("\u2713", "utf8")) + 1;
            res.write(sseLine.slice(0, splitPoint));
            setTimeout(() => {
                res.write(sseLine.slice(splitPoint));
                res.write("data: [DONE]\n\n");
                res.end();
            }, 15);
        });
    });

    await new Promise<void>((resolve: () => void) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const deltas: string[] = [];

    try {
        const req = streamChatCompletion({
            baseUrl: `http://127.0.0.1:${addr.port}/v1`,
            apiKey: "test-secret-key",
            model: "gpt-4o-mini",
            messages: [{ role: "user", content: "hi" }],
            temperature: 0.4,
            timeoutMs: 5000,
            callbacks: {
                onDelta: (c: string) => {
                    if (c) {
                        deltas.push(c);
                    }
                },
            },
        });
        const result = await req.promise;
        assert.strictEqual(receivedAuth, "Bearer test-secret-key");
        assert.strictEqual(receivedModel, "gpt-4o-mini");
        assert.strictEqual(result.aborted, false);
        assert.strictEqual(result.reasoning, "Step 1");
        assert.strictEqual(result.content, "Use O(n) \u2713");
        assert.strictEqual(deltas.join(""), "Use O(n) \u2713");
    } finally {
        server.close();
    }
});

test("streamChatCompletion falls back gracefully when server returns non-stream JSON", async () => {
    const server: http.Server = http.createServer((_req: http.IncomingMessage, res: http.ServerResponse) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
            choices: [{ message: { content: "Non-stream fallback works" } }],
        }));
    });

    await new Promise<void>((resolve: () => void) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };

    try {
        const result = await streamChatCompletion({
            baseUrl: `http://127.0.0.1:${addr.port}/v1`,
            apiKey: "",
            model: "local-model",
            messages: [{ role: "user", content: "hi" }],
            temperature: 0.2,
            timeoutMs: 5000,
        }).promise;
        assert.strictEqual(result.content, "Non-stream fallback works");
        assert.strictEqual(result.aborted, false);
    } finally {
        server.close();
    }
});

test("streamChatCompletion extracts detailed error message on HTTP 401", async () => {
    const server: http.Server = http.createServer((_req: http.IncomingMessage, res: http.ServerResponse) => {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "bad key xyz" } }));
    });

    await new Promise<void>((resolve: () => void) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };

    let thrown: Error | undefined;
    try {
        await streamChatCompletion({
            baseUrl: `http://127.0.0.1:${addr.port}/v1`,
            apiKey: "wrong",
            model: "gpt-4o-mini",
            messages: [{ role: "user", content: "hi" }],
            temperature: 0.4,
            timeoutMs: 5000,
        }).promise;
    } catch (err) {
        thrown = err as Error;
    } finally {
        server.close();
    }

    assert.ok(thrown, "Expected 401 error to be thrown");
    assert.ok(thrown!.message.indexOf("401") >= 0);
    assert.ok(thrown!.message.indexOf("bad key xyz") >= 0);
});

test("streamChatCompletion supports cancelling mid-stream cleanly", async () => {
    let serverRes: http.ServerResponse | undefined;
    const server: http.Server = http.createServer((_req: http.IncomingMessage, res: http.ServerResponse) => {
        serverRes = res;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"First chunk"}}]}\n\n');
    });

    await new Promise<void>((resolve: () => void) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };

    try {
        const req = streamChatCompletion({
            baseUrl: `http://127.0.0.1:${addr.port}/v1`,
            apiKey: "",
            model: "test",
            messages: [{ role: "user", content: "hi" }],
            temperature: 0.4,
            timeoutMs: 5000,
            callbacks: {
                onDelta: () => {
                    req.cancel();
                },
            },
        });
        const result = await req.promise;
        assert.strictEqual(result.aborted, true);
        assert.strictEqual(result.content, "First chunk");
    } finally {
        if (serverRes) {
            serverRes.end();
        }
        server.close();
    }
});

async function runAll(): Promise<void> {
    let passed: number = 0;
    let failed: number = 0;
    for (const tc of tests) {
        try {
            await tc.fn();
            passed++;
            process.stdout.write(`PASS: ${tc.name}\n`);
        } catch (err) {
            failed++;
            const msg: string = err instanceof Error ? (err.stack || err.message) : String(err);
            process.stderr.write(`FAIL: ${tc.name}\n${msg}\n`);
        }
    }
    process.stdout.write(`\nTotal: ${passed + failed}, Passed: ${passed}, Failed: ${failed}\n`);
    if (failed > 0) {
        process.exit(1);
    }
}

runAll();
