import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
  it("opens folders, files and strips there without asking", async () => {
    expect(await ask("editor_state")).toMatchObject({ windowAttached: true, buffers: [] });

    await inFileList("first.txt").click();
    await sheet("first.txt").getByRole("button", { name: "Keep" }).click();
    const two = path.join(root, "two");
    const second = path.join(two, "deep", "er", "second.txt");
    await ask("editor_open", { folderPath: two, filePath: second, line: 2 });
    await sheet("second.txt").waitFor();
    await inFileList("second.txt").waitFor();
    expect(await sheet("first.txt").count()).toBe(0);

    expect(await inFileList("third.txt").count()).toBe(0);
    await ask("file_list_show", { path: path.join(two, "other") });
    await inFileList("third.txt").waitFor();

    await ask("strip_show", {
      title: "Both",
      sheets: [{ filePath: second }, { filePath: path.join(two, "other", "third.txt") }],
      pointers: [],
    });
    await sheet("third.txt").waitFor();
    await page.getByRole("button", { name: "Back to yours" }).click();
    await sheet("third.txt").waitFor({ state: "detached" });
    await sheet("second.txt").waitFor();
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
