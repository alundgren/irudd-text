import fs from "node:fs/promises";
import path from "node:path";
import type { T3Chat } from "@irudd-text/authority";

export interface MessageInChat {
  readonly threadId: string;
  readonly text: string;
}

export interface FakeThreadMeta {
  readonly title?: string | undefined;
  readonly settled?: boolean | undefined;
  readonly archived?: boolean | undefined;
  readonly relationshipToParent?: string | null | undefined;
}

export interface FakeT3Code {
  readonly chat: (threadId: string) => T3Chat;
  readonly setThread: (threadId: string, meta: FakeThreadMeta) => Promise<void>;
  readonly messages: () => Promise<readonly MessageInChat[]>;
  readonly failWith: (problem: string | undefined) => Promise<void>;
  readonly answerAfter: (delayMs: number) => Promise<void>;
  readonly finishedRuns: () => Promise<number>;
  readonly isRunning: () => Promise<boolean>;
}

const PROGRAM = `
import fs from "node:fs";
const folder = import.meta.dirname;
const [, action, threadId] = process.argv.slice(2);
fs.appendFileSync(folder + "/runs.txt", process.pid + "\\n");
if (fs.existsSync(folder + "/delay.txt")) {
  const delayMs = Number(fs.readFileSync(folder + "/delay.txt", "utf8"));
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}
if (fs.existsSync(folder + "/problem.txt")) {
  process.stderr.write(fs.readFileSync(folder + "/problem.txt", "utf8"));
  process.exit(1);
}
if (action === "show") {
  const metaPath = folder + "/threads.json";
  const all = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, "utf8")) : {};
  const meta = all[threadId] ?? {};
  process.stdout.write(JSON.stringify({ thread: { threadId, title: "Chat " + threadId, ...meta } }));
} else {
  const text = fs.readFileSync(0, "utf8");
  fs.appendFileSync(folder + "/messages.jsonl", JSON.stringify({ threadId, text }) + "\\n");
}
`;

function hasEnded(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return false;
  } catch {
    return true;
  }
}

export async function installFakeT3Code(root: string): Promise<FakeT3Code> {
  const folder = path.join(root, "fake t3");
  const program = path.join(folder, "t3.mjs");
  const isWindows = process.platform === "win32";
  const cliPath = path.join(folder, isWindows ? "t3.cmd" : "t3");
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(program, PROGRAM);
  await fs.writeFile(
    cliPath,
    isWindows
      ? `@echo off\r\n"${process.execPath}" "${program}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${program}" "$@"\n`,
    { mode: 0o755 },
  );
  const runs = async (): Promise<readonly number[]> => {
    const lines = await fs.readFile(path.join(folder, "runs.txt"), "utf8").catch(() => "");
    return lines.split("\n").filter(Boolean).map(Number);
  };
  const threads: Record<string, FakeThreadMeta> = {};
  return {
    chat: (threadId) => ({ threadId, cliPath }),
    setThread: async (threadId, meta) => {
      threads[threadId] = meta;
      await fs.writeFile(path.join(folder, "threads.json"), JSON.stringify(threads));
    },
    finishedRuns: async () => (await runs()).filter(hasEnded).length,
    isRunning: async () => !(await runs()).every(hasEnded),
    messages: async () => {
      const lines = await fs.readFile(path.join(folder, "messages.jsonl"), "utf8").catch(() => "");
      return lines
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as MessageInChat);
    },
    failWith: async (problem) => {
      const file = path.join(folder, "problem.txt");
      await (problem === undefined ? fs.rm(file, { force: true }) : fs.writeFile(file, problem));
    },
    answerAfter: (delayMs) => fs.writeFile(path.join(folder, "delay.txt"), String(delayMs)),
  };
}

export function questionIdIn(message: MessageInChat): string {
  const questionId = /questionId ([0-9a-f-]+)/.exec(message.text)?.[1];
  if (questionId === undefined) {
    throw new Error(`No questionId in: ${message.text}`);
  }
  return questionId;
}
