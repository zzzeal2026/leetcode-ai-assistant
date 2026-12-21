// Copyright (c) jdneo. All rights reserved.
// Licensed under the MIT license.

import { IProblem } from "../shared";

export interface IParsedProblemDescription {
    id: string;
    title: string;
    url: string;
    tags: string[];
    companies: string[];
    category: string;
    difficulty: string;
    likes: string;
    dislikes: string;
    bodyHtml: string;
}

export interface IParsedSubmissionResult {
    statusTitle: string;
    isAccepted: boolean;
    messages: string[];
    sections: Array<{ title: string; content: string }>;
    raw: string;
    timestamp: number;
}

export function parseProblemDescription(descString: string, problem: IProblem): IParsedProblemDescription {
    const lines: string[] = (descString || "").replace(/\r\n/g, "\n").split("\n");
    const url: string = lines[2] || "";
    const categoryRaw: string = lines[8] || "";
    const difficultyRaw: string = lines[9] || "";
    const likesRaw: string = lines[10] || "";
    const dislikesRaw: string = lines[11] || "";
    const bodyLines: string[] = lines.length > 16 ? lines.slice(16) : lines;

    const extractAfterColon = (line: string): string => {
        const idx: number = line.indexOf(": ");
        return idx >= 0 ? line.slice(idx + 2).trim() : line.trim();
    };

    const bodyHtml: string = bodyLines
        .join("\n")
        .replace(/<pre>[\r\n]*([^]+?)[\r\n]*<\/pre>/g, "<pre><code>$1</code></pre>");

    return {
        id: problem.id,
        title: problem.name,
        url,
        tags: problem.tags || [],
        companies: problem.companies || [],
        category: categoryRaw.indexOf("* ") === 0 ? categoryRaw.slice(2).trim() : categoryRaw.trim(),
        difficulty: difficultyRaw.indexOf("* ") === 0 ? difficultyRaw.slice(2).trim() : (problem.difficulty || difficultyRaw.trim()),
        likes: extractAfterColon(likesRaw) || "-",
        dislikes: extractAfterColon(dislikesRaw) || "-",
        bodyHtml,
    };
}

export function parseSubmissionResult(rawInput: string, timestamp: number = Date.now()): IParsedSubmissionResult {
    const raw: string = (rawInput || "").concat("  √ ");
    const regSplit: RegExp = /  [√×✔✘vx] ([^]+?)\n(?=  [√×✔✘vx] )/g;
    const regKeyVal: RegExp = /(.+?): ([^]*)/;

    const messages: string[] = [];
    const sectionMap: { [key: string]: string[] } = {};
    const sectionOrder: string[] = [];

    let entry: RegExpExecArray | null;
    do {
        entry = regSplit.exec(raw);
        if (!entry) {
            continue;
        }
        const kvMatch: RegExpExecArray | null = regKeyVal.exec(entry[1]);
        if (kvMatch) {
            const key: string = kvMatch[1];
            const value: string = kvMatch[2];
            if (value) {
                if (!sectionMap[key]) {
                    sectionMap[key] = [];
                    sectionOrder.push(key);
                }
                sectionMap[key].push(value);
            }
        } else {
            messages.push(entry[1]);
        }
    } while (entry);

    const statusTitle: string = messages[0] || "Execution Result";
    const lowerTitle: string = statusTitle.toLowerCase();
    const isAccepted: boolean = lowerTitle.indexOf("accepted") >= 0 || lowerTitle.indexOf("finished") >= 0;

    const sections: Array<{ title: string; content: string }> = sectionOrder.map((key: string) => ({
        title: key,
        content: sectionMap[key].join("\n"),
    }));

    return {
        statusTitle,
        isAccepted,
        messages: messages.slice(1),
        sections,
        raw: rawInput,
        timestamp,
    };
}
