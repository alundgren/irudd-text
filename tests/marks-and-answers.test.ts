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
  type Mark,
  type Question,
} from "../packages/authority/src/index.ts";
import { connectAgent } from "../simulation/fakes/agent-in-t3-code.ts";
import { callTool, type InMemoryMcpClient } from "../simulation/fakes/in-memory-mcp-client.ts";
import {
  installFakeT3Code,
  questionIdIn,
  type FakeT3Code,
} from "../simulation/fakes/fake-t3-code.ts";

const CHAT = "thread:delegated-task:command%3Amcp%3Ac38527c2:1";
const AGENT_ID = `t3:${CHAT}`;
const LONG_AFTER_IT_GAVE_UP_MS = 60_000;
const FILE_TEXT = "alpha\nbeta\ngamma\ndelta\n";

let root: string;
let filePath: string;
let otherPath: string;
let endpoint: LocalIpcEndpoint;
let authority: AuthorityService;
let server: AuthorityIpcServer;
let human: AuthorityIpcClient;
let mcp: InMemoryMcpClient;
let t3: FakeT3Code;

async function startAuthority(): Promise<void> {
  authority = new AuthorityService({ stateDir: endpoint.stateDir, enableDiskWatcher: false });
  server = await startAuthorityIpcServer(authority, endpoint);
  human = new AuthorityIpcClient({ endpoint, clientName: "window", role: "renderer" });
}

async function stopAuthority(): Promise<void> {
  human.close();
  await server.close();
  await authority.close();
}

async function knownAgents() {
  return (await human.call("loadDesk", {})).presence.agents;
}

async function untilReachable(): Promise<void> {
  await expect.poll(knownAgents).toEqual([
    {
      agentId: AGENT_ID,
      name: "Test Agent",
      chatTitle: `Chat ${CHAT}`,
      folderName: path.basename(root),
      takesMarks: true,
      place: "resident",
    },
  ]);
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-marks-")));
  filePath = path.join(root, "greek.txt");
  otherPath = path.join(root, "other.txt");
  await fs.writeFile(filePath, FILE_TEXT, "utf8");
  await fs.writeFile(otherPath, "one\ntwo\nthree\n", "utf8");
  endpoint = resolveLocalIpcEndpoint({
    profile: `t${crypto.randomBytes(6).toString("hex")}`,
    stateDir: path.join(root, "state"),
  });
  await startAuthority();
  await human.call("openFolder", { path: root });
  t3 = await installFakeT3Code(root);
  mcp = await connectAgent(endpoint, "Test Agent", t3.chat(CHAT), root);
  await untilReachable();
});

afterEach(async () => {
  await mcp.close();
  await stopAuthority();
  await fs.rm(root, { recursive: true, force: true });
});

async function boxAround(lineText: string): Promise<Mark> {
  const { uri } = await human.call("openFile", { path: filePath });
  const from = FILE_TEXT.indexOf(lineText);
  return {
    markId: `mark-${lineText}`,
    number: 1,
    kind: "box",
    space: "text",
    uri,
    words: "why this?",
    points: [],
    anchor: { from, to: from + lineText.length },
  };
}

async function readMarks(questionId?: string): Promise<{ readonly question: unknown }> {
  const response = await callTool(mcp, "marks_read", questionId ? { questionId } : {});
  return response.result?.["structuredContent"] as { readonly question: unknown };
}

function ask(marks: readonly Mark[], message = ""): Promise<Question> {
  return human.call("askQuestion", {
    agentId: AGENT_ID,
    folderId: null,
    message,
    marks,
    picturePaths: [],
  });
}

async function currentQuestions(): Promise<readonly Question[]> {
  return (await human.call("loadDesk", {})).questions;
}

describe("sending marks to an agent", () => {
  it("puts the marks in the agent's chat, and shows its answer", async () => {
    const mark = await boxAround("beta");
    const asked = await ask([mark], "Explain");
    expect(asked.status).toBe("waiting");

    const [message, ...others] = await t3.messages();
    expect(others).toEqual([]);
    expect(message?.threadId).toBe(CHAT);
    expect(message?.text).toContain(`Explain\n\n1. ${filePath}, line 2: why this?`);
    expect((await readMarks(questionIdIn(message!))).question).toMatchObject({
      questionId: asked.questionId,
      message: "Explain",
      marks: [{ words: "why this?", startLine: 2, endLine: 2, markedText: "beta" }],
    });
    expect((await currentQuestions())[0]).toMatchObject({
      status: "looking",
      agentName: "Test Agent",
    });

    await callTool(mcp, "marks_answer", {
      questionId: asked.questionId,
      answers: [
        { markId: mark.markId, text: "It is the second letter." },
        { filePath: otherPath, line: 3, text: "Compare with this." },
      ],
    });
    const [answered] = await currentQuestions();
    expect(answered).toMatchObject({ status: "answered", agentName: "Test Agent" });
    expect(answered?.answers[0]).toMatchObject({ markId: mark.markId });
    expect(answered?.answers[1]?.place).toMatchObject({ quote: "three" });
  });

  it("keeps marks on their lines while the file is edited before the agent looks", async () => {
    const mark = await boxAround("gamma");
    await ask([mark]);
    await human.call("applyRawChanges", {
      uri: mark.uri,
      baseRev: 0,
      changes: [{ from: 0, to: 0, insert: "new first line\n" }],
    });

    expect((await readMarks()).question).toMatchObject({
      marks: [{ startLine: 4, endLine: 4, markedText: "gamma" }],
    });
  });

  it("finds the marked line again when the file changed while it was closed", async () => {
    const mark = await boxAround("gamma");
    await ask([mark]);
    await stopAuthority();
    await fs.writeFile(filePath, `extra\nextra\n${FILE_TEXT}`, "utf8");
    await startAuthority();

    expect((await readMarks()).question).toMatchObject({ marks: [{ startLine: 5 }] });
  });

  it("gives an unanswered question back when the agent goes away", async () => {
    const mark = await boxAround("beta");
    await ask([mark]);
    await readMarks();
    expect((await currentQuestions())[0]?.status).toBe("looking");

    await mcp.close();
    await expect.poll(async () => (await currentQuestions())[0]?.status).toBe("waiting");
  });

  it("gives a question back when the agent goes away after a first answer", async () => {
    const mark = await boxAround("beta");
    const { questionId } = await ask([mark]);
    await readMarks();
    await callTool(mcp, "marks_answer", { questionId, answers: [{ text: "done" }] });
    await callTool(mcp, "marks_answer", {
      questionId,
      answers: [{ text: "wait, more" }],
      isDone: false,
    });
    expect((await currentQuestions())[0]?.status).toBe("looking");

    await mcp.close();
    await expect.poll(async () => (await currentQuestions())[0]?.status).toBe("waiting");
  });

  it("keeps marks on lines that were edited and not saved before a restart", async () => {
    const mark = await boxAround("gamma");
    await ask([mark]);
    await human.call("applyRawChanges", {
      uri: mark.uri,
      baseRev: 0,
      changes: [
        { from: 0, to: FILE_TEXT.indexOf("delta"), insert: "one\ntwo\nthree\nfour\nGAMMA\n" },
      ],
    });
    const before = (await currentQuestions())[0]?.marks[0]?.anchor;
    await stopAuthority();
    await startAuthority();

    expect((await currentQuestions())[0]?.marks[0]?.anchor).toEqual(before);
  });

  it("wipes one answer and leaves the other marks and answers", async () => {
    const beta = await boxAround("beta");
    const gamma = { ...(await boxAround("gamma")), number: 2 };
    const { questionId } = await ask([beta, gamma]);
    await readMarks();
    await callTool(mcp, "marks_answer", {
      questionId,
      answers: [
        { text: "about all of it" },
        { filePath: otherPath, line: 2, text: "over there" },
        { markId: beta.markId, text: "about beta" },
      ],
    });
    const wipe = async (text: string) => {
      const answer = (await currentQuestions())[0]?.answers.find((given) => given.text === text);
      await human.call("wipeAnswer", { questionId, answerId: answer!.answerId });
      const [left] = await currentQuestions();
      return {
        marks: left?.marks.map((mark) => mark.markId),
        answers: left?.answers.map((given) => given.text),
      };
    };

    expect(await wipe("over there")).toEqual({
      marks: [beta.markId, gamma.markId],
      answers: ["about all of it", "about beta"],
    });
    expect(await wipe("about beta")).toEqual({
      marks: [gamma.markId],
      answers: ["about all of it"],
    });
    await wipe("about all of it");
    expect(await currentQuestions()).toEqual([]);
  });

  it("returns nothing when no marks were sent to this chat", async () => {
    await ask([await boxAround("beta")]);
    const other = await connectAgent(endpoint, "Other", t3.chat("chat-2"));
    const reply = await callTool(other, "marks_read");
    expect(reply.result?.["structuredContent"]).toEqual({ question: null });
    await other.close();
  });

  it("reaches a chat that went to sleep, until irudd-text restarts", async () => {
    await mcp.close();
    await untilReachable();
    await ask([], "Are you there?");
    expect((await t3.messages()).map(({ text }) => text.split("\n\n")[1])).toEqual([
      "Are you there?",
    ]);

    const runsBefore = await t3.finishedRuns();
    await stopAuthority();
    await startAuthority();
    expect(await knownAgents()).toEqual([]);
    expect(await t3.finishedRuns()).toBe(runsBefore);
  });

  it("does not offer a chat that T3 Code cannot reach", async () => {
    await mcp.close();
    await t3.failWith("The thread was not found.");
    const runsBefore = await t3.finishedRuns();
    const unreachable = await connectAgent(endpoint, "Gone", t3.chat("chat-gone"), root);
    await expect.poll(t3.finishedRuns).toBeGreaterThan(runsBefore);
    expect(await knownAgents()).toContainEqual({
      agentId: "t3:chat-gone",
      name: "Gone",
      folderName: path.basename(root),
      takesMarks: false,
      place: "resident",
    });
    await unreachable.close();
    await untilReachable();
  });

  it("says why marks could not be sent, and keeps no question", async () => {
    await t3.failWith("No running T3 Code server. Agents can list the others.");
    await expect(ask([await boxAround("beta")])).rejects.toThrow(/No running T3 Code server\.$/);
    expect(await currentQuestions()).toEqual([]);
  });

  it("never delivers marks after saying that they were not sent", async () => {
    await t3.answerAfter(LONG_AFTER_IT_GAVE_UP_MS);
    await expect(ask([await boxAround("beta")])).rejects.toThrow("did not answer in time");
    await expect.poll(t3.isRunning).toBe(false);
    expect(await t3.messages()).toEqual([]);
    expect(await currentQuestions()).toEqual([]);
  }, 20_000);

  it("sends an answered question again, and leaves it answered when that fails", async () => {
    const { questionId } = await ask([await boxAround("beta")]);
    await callTool(mcp, "marks_answer", { questionId, answers: [{ text: "done" }] });
    await t3.failWith("Closed");
    await expect(human.call("askAgain", { questionId, agentId: AGENT_ID })).rejects.toThrow(
      "Closed",
    );
    expect((await currentQuestions())[0]?.status).toBe("answered");

    await t3.failWith(undefined);
    await human.call("askAgain", { questionId, agentId: AGENT_ID });
    expect((await currentQuestions())[0]?.status).toBe("waiting");
    expect((await t3.messages()).map(questionIdIn)).toEqual([questionId, questionId]);
  });

  it("knows an agent outside T3 Code by name, and does not offer it marks", async () => {
    const other = await connectAgent(endpoint, "Terminal Agent", undefined, root);
    await expect
      .poll(knownAgents)
      .toContainEqual(expect.objectContaining({ name: "Terminal Agent", takesMarks: false }));
    const outsider = (await knownAgents()).find((agent) => !agent.takesMarks);
    await expect(
      human.call("askQuestion", {
        agentId: outsider!.agentId,
        folderId: null,
        message: "Hello",
        marks: [],
        picturePaths: [],
      }),
    ).rejects.toThrow("cannot be reached");
    await other.close();
    await untilReachable();
  });

  it("drops a question when its last mark is wiped", async () => {
    const mark = await boxAround("beta");
    const { questionId } = await ask([mark]);
    await human.call("wipeMarks", { questionId, markIds: [mark.markId] });
    expect(await currentQuestions()).toEqual([]);
    const late = await callTool(mcp, "marks_answer", { questionId, answers: [{ text: "late" }] });
    expect(late.result?.["isError"]).toBe(true);
  });
});

describe("an agent showing files", () => {
  it("lays out its own files and keeps the user's to go back to", async () => {
    const { uri } = await human.call("openFile", { path: filePath });
    const { folder } = await human.call("loadDesk", {});
    const arrangement = {
      folderId: folder?.folderId ?? null,
      sheets: [{ uri, view: "text", stashed: true }],
      shown: [uri],
      share: 0.5,
      activeUri: uri,
      drafts: [],
    } as const;
    await human.call("saveArrangement", arrangement);

    await callTool(mcp, "files_show", {
      title: "How they connect",
      sheets: [{ filePath: otherPath, note: "Starts here" }],
      pointers: [
        { from: { filePath: otherPath, line: 2 }, to: { filePath, line: 3 }, label: "calls" },
      ],
    });

    const desk = await human.call("loadDesk", {});
    expect(desk.arrangement).toEqual(arrangement);
    expect(desk.scenes[0]).toMatchObject({ title: "How they connect", agentName: "Test Agent" });
    expect(desk.scenes[0]?.sheets.map((sheet) => sheet.place.quote)).toEqual(["one", "gamma"]);
    expect(desk.scenes[0]?.pointers[0]).toMatchObject({ label: "calls", from: { quote: "two" } });
  });

  it("opens a file in the window as the user would", async () => {
    await human.call("openFile", { path: filePath });
    const seen: string[] = [];
    authority.subscribe((event) => seen.push(event.kind));
    await callTool(mcp, "editor_open", { filePath: otherPath, line: 2 });

    expect((await human.call("getEditorState", {})).activeUri).toContain(path.basename(otherPath));
    expect(seen).toContain("active_buffer_changed");
  });
});

describe("files that are closed", () => {
  it("closes a clean file nobody uses, and keeps unsaved work and files an agent uses", async () => {
    const { uri } = await human.call("openFile", { path: filePath });
    await human.call("leaveBuffer", { uri });
    expect(await human.call("getBufferSnapshot", { uri })).toBeNull();

    await callTool(mcp, "editor_open", { filePath });
    await human.call("leaveBuffer", { uri });
    expect(await human.call("getBufferSnapshot", { uri })).not.toBeNull();
  });

  it("keeps a file open that an agent laid out", async () => {
    await callTool(mcp, "files_show", { title: "One", sheets: [{ filePath }], pointers: [] });
    const { uri } = await human.call("openFile", { path: filePath, activate: false });
    await human.call("leaveBuffer", { uri });
    expect(await human.call("getBufferSnapshot", { uri })).not.toBeNull();
  });

  it("saves a new file under the chosen path", async () => {
    const created = await human.call("createUntitled", { content: "draft" });
    const target = path.join(root, "draft.txt");
    const saved = await human.call("saveUntitledAs", { uri: created.uri, path: target });
    expect(await fs.readFile(target, "utf8")).toBe("draft");
    expect(saved.dirty).toBe(false);
    const { buffers } = await human.call("getEditorState", {});
    expect(buffers.map(({ uri }) => uri)).toEqual([saved.uri]);
  });
});
