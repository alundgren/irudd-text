import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ElectronApplication, Page } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { resolveLocalIpcEndpoint } from "@irudd-text/authority";
import {
  callTool,
  createInMemoryStdioMcpClient,
} from "../simulation/fakes/in-memory-mcp-client.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const STEP_TIMEOUT_MS = 8_000;
const BAR_HEIGHT = 46;
const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let root: string;
let app: ElectronApplication;
let page: Page;
let mcp: Awaited<ReturnType<typeof createInMemoryStdioMcpClient>>;

async function ask(name: string, args: Record<string, unknown> = {}) {
  const reply = await callTool(mcp, name, args);
  expect(reply.result?.["isError"]).not.toBe(true);
  return reply.result?.["structuredContent"] as Record<string, unknown>;
}

function sheet(name: string) {
  return page.getByRole("region", { name, exact: true });
}

function inFileList(name: string) {
  return page.getByRole("treeitem", { name, exact: true });
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-agent-window-")));
  for (const file of ["one/first.txt", "two/deep/er/second.txt", "two/other/third.txt"]) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), "alpha\nbeta\n");
  }
  const endpoint = resolveLocalIpcEndpoint({
    profile: `agent${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
  });
  app = await launchHiddenDesktopApp({
    profile: endpoint.profile,
    stateDir: endpoint.stateDir,
    openFolderPath: path.join(root, "one"),
  });
  app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
  page = await app.firstWindow();
  await page.waitForSelector(READY_WINDOW_SELECTOR);
  mcp = await createInMemoryStdioMcpClient(endpoint);
  await mcp.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "helper", version: "1" },
  });
  await mcp.notify("notifications/initialized");
});

afterEach(async () => {
  await mcp.close();
  await app.close();
  await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
});

describe("an agent using the window", () => {
  it("opens folders and files there, and lays files out without asking", async () => {
    expect(await ask("editor_state")).toMatchObject({ windowAttached: true, buffers: [] });

    await inFileList("first.txt").click();
    await sheet("first.txt").getByRole("button", { name: "Put in the stash" }).click();
    const two = path.join(root, "two");
    const second = path.join(two, "deep", "er", "second.txt");
    await ask("editor_open", { folderPath: two, filePath: second, line: 2 });
    await sheet("second.txt").waitFor();
    await inFileList("second.txt").waitFor();
    expect(await sheet("first.txt").count()).toBe(0);

    expect(await inFileList("third.txt").count()).toBe(0);
    await ask("file_list_show", { path: path.join(two, "other") });
    await inFileList("third.txt").waitFor();

    await ask("files_show", {
      title: "Both",
      sheets: [{ filePath: second }, { filePath: path.join(two, "other", "third.txt") }],
      pointers: [],
    });
    await sheet("third.txt").waitFor();
    await page.getByRole("button", { name: "Back to yours" }).click();
    await sheet("third.txt").waitFor({ state: "detached" });
    await sheet("second.txt").waitFor();
  });

  it("opens and closes folders in the file list, and says what the list shows", async () => {
    const fileList = async () => (await ask("editor_state"))["fileList"];
    const two = path.join(root, "two");
    const nothingOpen = { isShown: true, openFolders: [] };
    expect(await fileList()).toEqual(nothingOpen);

    await ask("window_act", {
      action: { kind: "change_settings", settings: { filesOpen: false } },
    });
    await ask("editor_open", { folderPath: two });
    expect(await fileList()).toEqual({ isShown: false, openFolders: [] });
    expect(await ask("file_list_show", { path: two })).toEqual(nothingOpen);
    await inFileList("other").waitFor();

    const other = path.join(two, "other");
    const otherOpen = { isShown: true, openFolders: ["other"] };
    expect(await ask("file_list_show", { path: other })).toEqual(otherOpen);
    expect(await fileList()).toEqual(otherOpen);
    await inFileList("third.txt").waitFor();
    expect(await ask("file_list_show", { path: other, isOpen: false })).toEqual(nothingOpen);
    await inFileList("third.txt").waitFor({ state: "detached" });

    const outside = await callTool(mcp, "file_list_show", { path: path.join(root, "one") });
    expect(outside.result?.["isError"]).toBe(true);
    expect(JSON.stringify(outside.result)).toContain("Open its folder with editor_open");
  });

  it("keeps drawing when other windows cover it, so a picture can be taken", async () => {
    const isThrottled = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.getBackgroundThrottling(),
    );
    expect(isThrottled).toBe(false);
  });

  it("arranges, reads, marks and closes files as a person does by hand", async () => {
    const one = path.join(root, "one", "first.txt");
    const two = path.join(root, "two", "other", "third.txt");
    const first = (await ask("editor_open", { filePath: one }))["file"] as { uri: string };
    await ask("window_act", { action: { kind: "put_away", uri: first.uri } });
    const third = (await ask("editor_open", { filePath: two }))["file"] as { uri: string };
    const act = (action: Record<string, unknown>) => ask("window_act", { action });
    const arrangement = async () => (await ask("editor_state"))["arrangement"];
    const stashed = async () => {
      const { sheets, shown } = (await arrangement()) as {
        readonly sheets: readonly { readonly uri: string }[];
        readonly shown: readonly string[];
      };
      return sheets.map(({ uri }) => uri).filter((uri) => !shown.includes(uri));
    };

    await expect.poll(arrangement).toMatchObject({ shown: [third.uri] });
    expect(await stashed()).toEqual([first.uri]);
    await act({ kind: "show", uri: first.uri, at: "left" });
    await act({ kind: "share_window", leftPart: 0.7 });
    expect(await arrangement()).toMatchObject({ shown: [first.uri, third.uri], share: 0.7 });
    await act({ kind: "put_away", uri: third.uri });
    expect(await arrangement()).toMatchObject({ shown: [first.uri] });
    expect(await stashed()).toEqual([third.uri]);
    await act({ kind: "put_away", uri: first.uri });
    expect(await stashed()).toEqual([first.uri, third.uri]);
    await act({ kind: "move_in_stash", uri: third.uri, after: null });
    expect(await stashed()).toEqual([third.uri, first.uri]);
    await act({ kind: "undo_arranging" });
    expect(await stashed()).toEqual([first.uri, third.uri]);

    await act({ kind: "select", uri: first.uri, line: 2, column: 2, endLine: 2, endColumn: 4 });
    await expect
      .poll(async () => (await ask("editor_state"))["viewport"])
      .toMatchObject({ uri: first.uri, selection: { anchor: 7, head: 9 } });
    await act({ kind: "find", uri: first.uri, text: "alpha" });
    await page.getByRole("textbox", { name: "Find in this file" }).waitFor();
    await act({ kind: "find", uri: first.uri, text: null });

    await act({ kind: "mark", uri: first.uri, line: 2, words: "Why beta?" });
    const marked = await ask("editor_state");
    expect(marked["unsentMarks"]).toMatchObject([{ uri: first.uri, words: "Why beta?" }]);
    expect(marked["folder"]).toMatchObject({ rootPath: path.dirname(one) });
    await act({ kind: "send_marks", message: "Look here" });
    const { question } = (await ask("marks_wait", { waitSeconds: 5 })) as {
      question: { questionId: string; marks: { startLine: number; words: string }[] };
    };
    expect(question.marks).toMatchObject([{ startLine: 2, endLine: 2, words: "Why beta?" }]);
    await ask("marks_wipe", { questionId: question.questionId });
    expect((await ask("editor_state"))["questions"]).toEqual([]);

    await act({ kind: "stash", isOpen: true, words: "thi" });
    const { picturePath } = (await ask("window_look")) as { picturePath: string };
    expect((await fs.stat(picturePath)).size).toBeGreaterThan(0);
    await act({ kind: "stash", isOpen: false });

    await act({ kind: "drawer", page: "settings" });
    await page.getByRole("dialog", { name: "Drawer" }).waitFor();
    await act({ kind: "drawer", page: null });
    await act({ kind: "change_settings", settings: { textSize: 99 } });
    expect((await ask("editor_state"))["settings"]).toMatchObject({ textSize: 24 });

    const made = (await ask("buffer_new", { text: "draft" })) as { uri: string };
    const refusal = await callTool(mcp, "window_act", { action: { kind: "close", uri: made.uri } });
    expect(refusal.result?.["isError"]).toBe(true);
    const taken = await callTool(mcp, "buffer_save_as", { uri: made.uri, path: one });
    expect(taken.result?.["isError"]).toBe(true);
    const saved = (await ask("buffer_save_as", {
      uri: made.uri,
      path: path.join(root, "one", "named.txt"),
    })) as { uri: string };
    await act({ kind: "close", uri: saved.uri });
    await act({ kind: "close", uri: first.uri });
    expect(await stashed()).toEqual([third.uri]);
  });

  it("sees a picture as a picture, and keeps the search in a file that gets a new name", async () => {
    const picture = path.join(root, "one", "dot.png");
    await fs.writeFile(picture, Buffer.from(ONE_PIXEL_PNG, "base64"));
    await ask("editor_open", { filePath: picture });
    await sheet("dot.png").getByRole("img").waitFor();

    const first = path.join(root, "one", "first.txt");
    const { file } = (await ask("editor_open", { filePath: first })) as { file: { uri: string } };
    await ask("window_act", { action: { kind: "find", uri: file.uri, text: "beta" } });
    await ask("entry_rename", { path: first, name: "renamed.txt" });
    const search = sheet("renamed.txt").getByRole("textbox", { name: "Find in this file" });
    expect(await search.inputValue()).toBe("beta");
    await ask("window_act", { action: { kind: "close", uri: file.uri } });
    await ask("editor_open", { filePath: path.join(root, "one", "renamed.txt") });
    await sheet("renamed.txt").waitFor();
    expect(await search.count()).toBe(0);
  });

  it("looks at a picture in close-up, and moves the message box off what it covers", async () => {
    const picture = path.join(root, "one", "dot.svg");
    await fs.writeFile(
      picture,
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300"/></svg>',
    );
    const { file } = (await ask("editor_open", { filePath: picture })) as { file: { uri: string } };
    const act = (action: Record<string, unknown>) => ask("window_act", { action });
    const image = sheet("dot.svg").getByRole("img");

    await act({ kind: "close_up", uri: file.uri, zoom: 4, middle: { x: 0.5, y: 0.5 } });
    await page.waitForFunction(
      () => (document.querySelector("img.picture")?.getBoundingClientRect().width ?? 0) > 1_590,
    );
    await act({ kind: "close_up", uri: null });
    await expect.poll(async () => (await image.boundingBox())?.width ?? 0).toBeLessThan(401);
    const first = pathToFileURL(path.join(root, "one", "first.txt")).href;
    const refused = await callTool(mcp, "window_act", {
      action: { kind: "close_up", uri: first },
    });
    expect(refused.result?.["isError"]).toBe(true);

    await ask("editor_open", { filePath: path.join(root, "one", "first.txt") });
    await act({ kind: "mark", uri: first, line: 1, words: "look" });
    const box = page.getByRole("form", { name: "Message to the agent" });
    const before = (await box.boundingBox())!;
    await act({ kind: "move_message_box", to: { x: 0, y: 0 } });
    const after = (await box.boundingBox())!;
    expect(after.x).toBeLessThan(before.x);
    expect(after.y).toBeLessThan(before.y);
  });

  it("is told apart from no agent, and connecting one stays clear of the window's buttons", async () => {
    await mcp.close();
    await page.getByRole("button", { name: "Connect an agent" }).click();
    const drawer = page.getByRole("dialog", { name: "Drawer" });
    await drawer.getByRole("button", { name: "Copy for Claude Code" }).waitFor();
    expect((await drawer.boundingBox())!.y).toBeGreaterThanOrEqual(BAR_HEIGHT);
    await drawer.getByRole("button", { name: "Close the drawer" }).click();
    await drawer.waitFor({ state: "hidden" });
  });
});
