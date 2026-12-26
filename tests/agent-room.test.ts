import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  AuthorityIpcClient,
  AuthorityService,
  resolveLocalIpcEndpoint,
  startAuthorityIpcServer,
  type AuthorityIpcServer,
  type LocalIpcEndpoint,
} from "../packages/authority/src/index.ts";
import { connectAgent } from "../simulation/fakes/agent-in-t3-code.ts";
import { installFakeT3Code, type FakeT3Code } from "../simulation/fakes/fake-t3-code.ts";
import { callTool, type InMemoryMcpClient } from "../simulation/fakes/in-memory-mcp-client.ts";

let root: string;
let endpoint: LocalIpcEndpoint;
let authority: AuthorityService;
let server: AuthorityIpcServer;
let human: AuthorityIpcClient;
let t3: FakeT3Code;
let agents: InMemoryMcpClient[];

async function presence() {
  return (await human.call("loadDesk", {})).presence;
}

async function connect(name: string, threadId: string | undefined, workingFolder?: string) {
  const client = await connectAgent(
    endpoint,
    name,
    threadId === undefined ? undefined : t3.chat(threadId),
    workingFolder,
  );
  agents.push(client);
  return client;
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-room-")));
  endpoint = resolveLocalIpcEndpoint({
    profile: `r${crypto.randomBytes(6).toString("hex")}`,
    stateDir: path.join(root, "state"),
  });
  authority = new AuthorityService({ stateDir: endpoint.stateDir, enableDiskWatcher: false });
  server = await startAuthorityIpcServer(authority, endpoint);
  human = new AuthorityIpcClient({ endpoint, clientName: "window", role: "renderer" });
  t3 = await installFakeT3Code(root);
  agents = [];
});

afterEach(async () => {
  await Promise.all(agents.map((agent) => agent.close()));
  human.close();
  await server.close();
  await authority.close();
  await fs.rm(root, { recursive: true, force: true });
});

describe("folder-scoped agent room", () => {
  it("keeps separate git worktrees and nested worktrees in different rooms, while matching subfolders", async () => {
    const mainRepo = path.join(root, "repo-main");
    const subFolder = path.join(mainRepo, "packages", "core");
    const nestedWorktree = path.join(mainRepo, ".worktrees", "feature-a");
    const siblingWorktree = path.join(root, "repo-wt-b");

    await fs.mkdir(path.join(mainRepo, ".git"), { recursive: true });
    await fs.mkdir(subFolder, { recursive: true });
    await fs.mkdir(nestedWorktree, { recursive: true });
    await fs.writeFile(
      path.join(nestedWorktree, ".git"),
      "gitdir: ../../.git/worktrees/feature-a\n",
    );
    await fs.mkdir(siblingWorktree, { recursive: true });
    await fs.writeFile(
      path.join(siblingWorktree, ".git"),
      "gitdir: ../repo-main/.git/worktrees/b\n",
    );

    await human.call("openFolder", { path: mainRepo });
    await connect("MainSub", "chat-main", subFolder);
    await connect("NestedWT", "chat-nested", nestedWorktree);
    await connect("SiblingWT", "chat-sibling", siblingWorktree);

    await expect.poll(presence).toEqual({
      canSendMarks: true,
      agents: expect.arrayContaining([
        expect.objectContaining({ agentId: "t3:chat-main", place: "resident", takesMarks: true }),
        expect.objectContaining({
          agentId: "t3:chat-nested",
          place: "elsewhere",
          takesMarks: true,
        }),
        expect.objectContaining({
          agentId: "t3:chat-sibling",
          place: "elsewhere",
          takesMarks: true,
        }),
      ]),
    });

    await human.call("openFolder", { path: nestedWorktree });
    await expect.poll(presence).toEqual({
      canSendMarks: true,
      agents: expect.arrayContaining([
        expect.objectContaining({ agentId: "t3:chat-nested", place: "resident", takesMarks: true }),
        expect.objectContaining({ agentId: "t3:chat-main", place: "elsewhere", takesMarks: true }),
        expect.objectContaining({
          agentId: "t3:chat-sibling",
          place: "elsewhere",
          takesMarks: true,
        }),
      ]),
    });
  });

  it("starts empty with no folder open, joins on successful tool call or invite, and clears visits on folder switch", async () => {
    const otherRepo = path.join(root, "other-repo");
    const nextRepo = path.join(root, "next-repo");
    await fs.mkdir(otherRepo, { recursive: true });
    await fs.mkdir(nextRepo, { recursive: true });

    const outsider = await connect("Antigravity", "chat-other", otherRepo);
    await expect.poll(presence).toEqual({
      canSendMarks: false,
      agents: [
        expect.objectContaining({
          agentId: "t3:chat-other",
          place: "elsewhere",
          folderName: "other-repo",
          takesMarks: true,
        }),
      ],
    });

    const failed = await callTool(outsider, "buffer_read", {
      uri: "file:///definitely-missing-file.txt",
    });
    expect(failed.result?.["isError"]).toBe(true);
    expect((await presence()).canSendMarks).toBe(false);

    const created = await callTool(outsider, "buffer_new", { content: "scratch note" });
    expect(created.result?.["isError"]).not.toBe(true);
    await expect.poll(presence).toEqual({
      canSendMarks: true,
      agents: [expect.objectContaining({ agentId: "t3:chat-other", place: "visitor" })],
    });

    await human.call("openFolder", { path: nextRepo });
    await expect.poll(presence).toEqual({
      canSendMarks: false,
      agents: [expect.objectContaining({ agentId: "t3:chat-other", place: "elsewhere" })],
    });

    await human.call("inviteAgent", { agentId: "t3:chat-other" });
    await expect.poll(presence).toEqual({
      canSendMarks: true,
      agents: [expect.objectContaining({ agentId: "t3:chat-other", place: "visitor" })],
    });
  });

  it("ignores subagents and settled chats, while keeping forked chats normal", async () => {
    const repo = path.join(root, "repo");
    await fs.mkdir(repo, { recursive: true });
    await human.call("openFolder", { path: repo });

    await t3.setThread("chat-sub", { relationshipToParent: "subagent" });
    await t3.setThread("chat-fork", { relationshipToParent: "fork" });
    await t3.setThread("chat-done", { settled: true });

    const sub = await connect("Sub", "chat-sub", repo);
    await connect("Fork", "chat-fork", repo);
    await connect("Done", "chat-done", repo);

    await expect.poll(presence).toEqual({
      canSendMarks: true,
      agents: [
        expect.objectContaining({ agentId: "t3:chat-done", takesMarks: false, place: "resident" }),
        expect.objectContaining({ agentId: "t3:chat-fork", takesMarks: true, place: "resident" }),
      ],
    });

    const reply = await callTool(sub, "buffer_new", { content: "from sub" });
    expect(reply.result?.["isError"]).not.toBe(true);
    expect((await presence()).agents.some((agent) => agent.agentId === "t3:chat-sub")).toBe(false);
  });

  it("never matches an agent started in the home folder as a resident", async () => {
    const repo = path.join(root, "repo");
    await fs.mkdir(repo, { recursive: true });
    await human.call("openFolder", { path: repo });
    await connect("HomeAgent", "chat-home", os.homedir());

    await expect.poll(presence).toEqual({
      canSendMarks: false,
      agents: [expect.objectContaining({ agentId: "t3:chat-home", place: "elsewhere" })],
    });
  });
});
