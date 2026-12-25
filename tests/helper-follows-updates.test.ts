import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createServerFinder } from "../packages/mcp-bridge/src/relay/find-server.ts";
import { onEachLine } from "../packages/mcp-bridge/src/relay/messages.ts";
import { ServerRelay } from "../packages/mcp-bridge/src/relay/server-relay.ts";

interface Reply {
  readonly id?: number | string;
  readonly method?: string;
  readonly result?: { readonly build: string; readonly agent: string };
}

const BUILD_A = "a".repeat(40);
const BUILD_B = "b".repeat(40);
const NOTICES_WITHIN = { timeout: 10_000 };

const WORKING_HELPER = `
import readline from "node:readline";
let agent = "";
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") agent = params.clientInfo.name;
  if (id === undefined) return;
  if (params?.waitMs) await new Promise((resolve) => setTimeout(resolve, params.waitMs));
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: { build: BUILD, agent } }) + "\\n");
});
`;

let root: string;
let relay: ServerRelay;
let input: PassThrough;
let replies: Reply[];
let exitCode: number | undefined;

function helperOf(build: string): string {
  return path.join(root, "builds", build, "mcp", "mcp-server.mjs");
}

async function addBuild(build: string, program: string): Promise<void> {
  await fs.mkdir(path.dirname(helperOf(build)), { recursive: true });
  await fs.writeFile(
    helperOf(build),
    `const BUILD = ${JSON.stringify(build.slice(0, 1))};\n${program}`,
  );
}

async function updateTo(build: string): Promise<void> {
  const link = path.join(root, "current");
  await fs.rm(link, { force: true });
  await fs.symlink(path.join(root, "builds", build), link, "junction");
}

function send(message: Record<string, unknown>): void {
  input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

async function replyTo(id: number): Promise<Reply["result"]> {
  await expect.poll(() => replies.some((reply) => reply.id === id), NOTICES_WITHIN).toBe(true);
  return replies.find((reply) => reply.id === id)?.result;
}

function toolsChangedCount(): number {
  return replies.filter(({ method }) => method === "notifications/tools/list_changed").length;
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-helper-")));
  await addBuild(BUILD_A, WORKING_HELPER);
  await updateTo(BUILD_A);
  input = new PassThrough();
  replies = [];
  exitCode = undefined;
  const output = new PassThrough();
  onEachLine(output, (line) => replies.push(JSON.parse(line) as Reply));
  relay = new ServerRelay({
    input,
    output,
    ...createServerFinder(path.join(path.dirname(helperOf(BUILD_A)), "mcp-shim.mjs")),
    onEnd: (code) => {
      exitCode = code;
    },
  });
  relay.start();
  send({ id: 1, method: "initialize", params: { clientInfo: { name: "helper" } } });
  await replyTo(1);
  send({ method: "notifications/initialized" });
});

afterEach(async () => {
  relay.stop();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("an agent that is connected while irudd-text updates", () => {
  it("gets its next answer from the updated helper, which knows who it is", async () => {
    send({ id: 2, method: "tools/call" });
    expect(await replyTo(2)).toEqual({ build: "a", agent: "helper" });

    await addBuild(BUILD_B, WORKING_HELPER);
    await updateTo(BUILD_B);
    send({ id: 3, method: "tools/call" });
    expect(await replyTo(3)).toEqual({ build: "b", agent: "helper" });
    expect(toolsChangedCount()).toBe(1);
    expect(replies.map(({ id }) => id).filter((id) => id !== undefined)).toEqual([1, 2, 3]);
  });

  it("is moved over without asking for anything", async () => {
    await addBuild(BUILD_B, WORKING_HELPER);
    await updateTo(BUILD_B);
    await expect.poll(toolsChangedCount, NOTICES_WITHIN).toBe(1);
  });

  it("still gets the answer it was waiting for", async () => {
    send({ id: 2, method: "tools/call", params: { waitMs: 1_500 } });
    await addBuild(BUILD_B, WORKING_HELPER);
    await updateTo(BUILD_B);
    send({ id: 3, method: "tools/call" });
    expect(await replyTo(3)).toEqual({ build: "b", agent: "helper" });
    expect(await replyTo(2)).toEqual({ build: "a", agent: "helper" });
  });

  it("does not wait for an answer it cancelled", async () => {
    send({ id: 2, method: "tools/call", params: { waitMs: 60_000 } });
    send({ method: "notifications/cancelled", params: { requestId: 2 } });
    await addBuild(BUILD_B, WORKING_HELPER);
    await updateTo(BUILD_B);
    send({ id: 3, method: "tools/call" });
    expect(await replyTo(3)).toEqual({ build: "b", agent: "helper" });
  });

  it("keeps the helper it has when the updated one does not start", async () => {
    await addBuild(BUILD_B, "process.exit(1);");
    await updateTo(BUILD_B);
    send({ id: 2, method: "tools/call" });
    expect(await replyTo(2)).toEqual({ build: "a", agent: "helper" });
    expect(toolsChangedCount()).toBe(0);
    expect(exitCode).toBeUndefined();
  });

  it("keeps the helper it has when the active build has none", async () => {
    await fs.mkdir(path.join(root, "builds", BUILD_B));
    await updateTo(BUILD_B);
    send({ id: 2, method: "tools/call" });
    expect(await replyTo(2)).toEqual({ build: "a", agent: "helper" });
  });
});

it("ends the helper when the agent goes away", async () => {
  input.end();
  await expect.poll(() => exitCode, NOTICES_WITHIN).toBe(0);
});
