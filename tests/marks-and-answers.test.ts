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
import {
  callTool,
  createInMemoryStdioMcpClient,
  type InMemoryMcpClient,
} from "../simulation/fakes/in-memory-mcp-client.ts";

const FILE_TEXT = "alpha\nbeta\ngamma\ndelta\n";

let root: string;
let filePath: string;
let otherPath: string;
let endpoint: LocalIpcEndpoint;
let authority: AuthorityService;
let server: AuthorityIpcServer;
let human: AuthorityIpcClient;
let mcp: InMemoryMcpClient;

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

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-marks-"));
  filePath = path.join(root, "greek.txt");
  otherPath = path.join(root, "other.txt");
  await fs.writeFile(filePath, FILE_TEXT, "utf8");
  await fs.writeFile(otherPath, "one\ntwo\nthree\n", "utf8");
  endpoint = resolveLocalIpcEndpoint({
    profile: `t${crypto.randomBytes(6).toString("hex")}`,
    stateDir: path.join(root, "state"),
  });
  await startAuthority();
  mcp = await createInMemoryStdioMcpClient(endpoint);
  await mcp.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test-agent", title: "Test Agent", version: "1.0.0" },
  });
  await mcp.notify("notifications/initialized");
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

async function waitForMarks(waitSeconds = 3): Promise<{ readonly question: unknown }> {
  const response = await callTool(mcp, "marks_wait", { waitSeconds });
  return response.result?.["structuredContent"] as { readonly question: unknown };
}

function ask(marks: readonly Mark[], message = ""): Promise<Question> {
  return human.call("askQuestion", { folderId: null, message, marks, picturePaths: [] });
}

async function currentQuestions(): Promise<readonly Question[]> {
  return (await human.call("loadDesk", {})).questions;
}

describe("sending marks to an agent", () => {
  it("wakes a listening agent with the marked lines and shows its answer", async () => {
    const mark = await boxAround("beta");
    const waiting = waitForMarks();
    await expect
      .poll(async () => (await human.call("loadDesk", {})).presence)
      .toEqual({ agents: [{ name: "Test Agent", listening: true }] });

    const asked = await human.call("askQuestion", {
      folderId: null,
      message: "Explain",
      marks: [mark],
      picturePaths: [],
    });
    expect(asked.status).toBe("looking");
    expect((await waiting).question).toMatchObject({
      questionId: asked.questionId,
      message: "Explain",
      marks: [{ words: "why this?", startLine: 2, endLine: 2, markedText: "beta" }],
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
    await human.call("askQuestion", {
      folderId: null,
      message: "",
      marks: [mark],
      picturePaths: [],
    });
    await human.call("applyRawChanges", {
      uri: mark.uri,
      baseRev: 0,
      changes: [{ from: 0, to: 0, insert: "new first line\n" }],
    });

    expect((await waitForMarks()).question).toMatchObject({
      marks: [{ startLine: 4, endLine: 4, markedText: "gamma" }],
    });
  });

  it("finds the marked line again when the file changed while it was closed", async () => {
    const mark = await boxAround("gamma");
    await human.call("askQuestion", {
      folderId: null,
      message: "",
      marks: [mark],
      picturePaths: [],
    });
    await stopAuthority();
    await fs.writeFile(filePath, `extra\nextra\n${FILE_TEXT}`, "utf8");
    await startAuthority();

    expect((await waitForMarks()).question).toMatchObject({ marks: [{ startLine: 5 }] });
  });

  it("gives an unanswered question back when the agent goes away", async () => {
    const mark = await boxAround("beta");
    await human.call("askQuestion", {
      folderId: null,
      message: "",
      marks: [mark],
      picturePaths: [],
    });
    await waitForMarks();
    expect((await currentQuestions())[0]?.status).toBe("looking");

    await mcp.close();
    await expect.poll(async () => (await currentQuestions())[0]?.status).toBe("waiting");
    expect((await human.call("loadDesk", {})).presence.agents).toEqual([]);
  });

  it("gives a question back when the agent goes away after a first answer", async () => {
    const mark = await boxAround("beta");
    const { questionId } = await ask([mark]);
    await waitForMarks();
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
    await waitForMarks();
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

  it("returns nothing when no marks arrive in time", async () => {
    expect(await waitForMarks(0)).toEqual({ question: null });
  });

  it("drops a question when its last mark is wiped", async () => {
    const mark = await boxAround("beta");
    const { questionId } = await human.call("askQuestion", {
      folderId: null,
      message: "",
      marks: [mark],
      picturePaths: [],
    });
    await human.call("wipeMarks", { questionId, markIds: [mark.markId] });
    expect(await currentQuestions()).toEqual([]);
    const late = await callTool(mcp, "marks_answer", { questionId, answers: [{ text: "late" }] });
    expect(late.result?.["isError"]).toBe(true);
  });
});

describe("an agent showing files", () => {
  it("lays out its own files and keeps the user's to go back to", async () => {
    const { uri } = await human.call("openFile", { path: filePath });
    const arrangement = {
      folderId: null,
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
