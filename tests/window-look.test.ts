import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ElectronApplication, Page } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  AuthorityService,
  resolveLocalIpcEndpoint,
  startAuthorityIpcServer,
} from "@irudd-text/authority";
import type { BrowserWindow, NativeImage } from "electron";
import {
  MAX_PICTURES_AT_ONCE,
  MarkPictures,
  clampPictureArea,
  pngDimensions,
} from "../apps/desktop/src/main/mark-pictures.ts";
import { decodePictureParams } from "../apps/desktop/src/main/ipc-handlers.ts";
import {
  clampToViewport,
  intersectRects,
} from "../apps/desktop/src/renderer/app/window-picture.ts";
import { connectAgentInT3Code } from "../simulation/fakes/agent-in-t3-code.ts";
import {
  callTool,
  createInMemoryStdioMcpClient,
  type InMemoryMcpClient,
} from "../simulation/fakes/in-memory-mcp-client.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const STEP_TIMEOUT_MS = 8_000;
const MARKDOWN_SAMPLE = [
  "# Heading",
  "",
  "Some prose in the Markdown preview.",
  "",
  "- First item",
  "- Second item",
].join("\n");
const HTML_SAMPLE = [
  "<!doctype html>",
  "<html>",
  "<head><style>body { margin: 0; background: #224466; color: #ffffff; font: 24px sans-serif; padding: 24px; }</style></head>",
  "<body><main id='preview-card'>Isolated HTML preview</main></body>",
  "</html>",
].join("");
const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function errorText(reply: Awaited<ReturnType<typeof callTool>>): string {
  const content = (reply.result?.["content"] as readonly { readonly text?: string }[]) ?? [];
  return content.map((block) => block.text ?? "").join("\n");
}

async function readPngSize(picturePath: string) {
  const bytes = await fs.readFile(picturePath);
  expect(bytes.length).toBeGreaterThan(0);
  const size = pngDimensions(bytes);
  expect(size).toBeDefined();
  return size!;
}

describe("window_look geometry helpers", () => {
  it("clamps viewport and main capture areas and drops empty or offscreen rects", () => {
    expect(
      intersectRects(
        { left: -200, top: -150, right: 1_400, bottom: 1_200 },
        { left: 0, top: 88, right: 1_000, bottom: 700 },
      ),
    ).toEqual({
      left: 0,
      top: 88,
      right: 1_000,
      bottom: 700,
    });
    expect(clampToViewport({ left: -10, top: 20, right: 300, bottom: 500 }, 250, 400)).toEqual({
      x: 0,
      y: 20,
      width: 250,
      height: 380,
    });
    expect(
      clampToViewport({ left: 300, top: 0, right: 400, bottom: 100 }, 250, 400),
    ).toBeUndefined();
    expect(clampToViewport({ left: 10, top: 10, right: 10, bottom: 50 }, 250, 400)).toBeUndefined();
    expect(clampToViewport({ left: 0, top: 0, right: 100, bottom: 100 }, 0, 400)).toBeUndefined();

    expect(clampPictureArea({ x: 10.4, y: 20.6, width: 100.3, height: 50.2 }, 120, 80)).toEqual({
      x: 10,
      y: 20,
      width: 101,
      height: 51,
    });
    expect(clampPictureArea({ x: -5, y: 0, width: 40, height: 30 }, 120, 80)).toEqual({
      x: 0,
      y: 0,
      width: 35,
      height: 30,
    });
    expect(clampPictureArea({ x: 200, y: 0, width: 40, height: 30 }, 120, 80)).toBeUndefined();
    expect(clampPictureArea({ x: 0, y: 0, width: 0, height: 30 }, 120, 80)).toBeUndefined();
    expect(clampPictureArea({ x: 0, y: 0, width: 40, height: 30 }, 0, 80)).toBeUndefined();
  });

  it("reads PNG dimensions from valid headers and rejects invalid bytes", () => {
    const fakePng = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(fakePng, 0);
    fakePng.writeUInt32BE(640, 16);
    fakePng.writeUInt32BE(480, 20);
    expect(pngDimensions(fakePng)).toEqual({ width: 640, height: 480 });
    expect(pngDimensions(Buffer.from("not a png"))).toBeUndefined();
    expect(pngDimensions(Buffer.alloc(10))).toBeUndefined();
  });

  it("enforces MAX_PICTURES_AT_ONCE when decoding picture IPC params", () => {
    const area = { x: 0, y: 0, width: 100, height: 100 };
    expect(decodePictureParams({ maxWidth: 800 })).toEqual({ maxWidth: 800 });
    expect(
      decodePictureParams({ areas: Array.from({ length: MAX_PICTURES_AT_ONCE }, () => area) })
        .areas,
    ).toHaveLength(MAX_PICTURES_AT_ONCE);
    expect(() =>
      decodePictureParams({
        areas: Array.from({ length: MAX_PICTURES_AT_ONCE + 1 }, () => area),
      }),
    ).toThrow();
  });

  it("handles destroyed windows and minimized [0, 0] whole-window capture safely in MarkPictures", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-mark-pictures-"));
    try {
      const pngBytes = Buffer.from(ONE_PIXEL_PNG, "base64");
      const fakeImage = {
        isEmpty: () => false,
        toPNG: () => pngBytes,
        getScaleFactors: () => [1],
      } as unknown as NativeImage;

      let destroyed = true;
      let getContentSizeCalls = 0;
      const captureCalls: unknown[] = [];
      const fakeWindow = {
        isDestroyed: () => destroyed,
        getContentSize: () => {
          getContentSizeCalls += 1;
          if (destroyed) {
            throw new Error("Object has been destroyed");
          }
          return [0, 0];
        },
        webContents: {
          isDestroyed: () => destroyed,
          capturePage: async (rect?: unknown) => {
            if (destroyed) {
              throw new Error("Object has been destroyed");
            }
            captureCalls.push(rect);
            return fakeImage;
          },
        },
      } as unknown as BrowserWindow;

      const pictures = new MarkPictures(stateDir, () => fakeWindow);
      expect(await pictures.take(undefined)).toEqual([]);
      expect(getContentSizeCalls).toBe(0);

      destroyed = false;
      const wholePaths = await pictures.take(undefined);
      expect(wholePaths).toHaveLength(1);
      expect(captureCalls).toEqual([undefined]);
      expect(getContentSizeCalls).toBe(0);
      expect(await readPngSize(wholePaths[0]!)).toEqual({ width: 1, height: 1 });

      const areaPaths = await pictures.take([{ x: 0, y: 0, width: 100, height: 100 }]);
      expect(areaPaths).toEqual([]);
      expect(getContentSizeCalls).toBe(1);

      const midCaptureWindow = {
        isDestroyed: () => destroyed,
        getContentSize: () => [800, 600],
        webContents: {
          isDestroyed: () => destroyed,
          capturePage: async () => {
            destroyed = true;
            throw new Error("Object has been destroyed");
          },
        },
      } as unknown as BrowserWindow;
      const midCapture = new MarkPictures(stateDir, () => midCaptureWindow);
      expect(await midCapture.take(undefined)).toEqual([]);
    } finally {
      await fs.rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

describe("window_look without an attached window", () => {
  it("returns a clear error when the authority runs headless", async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "irudd-look-headless-")),
    );
    const endpoint = resolveLocalIpcEndpoint({
      profile: `headless${crypto.randomBytes(4).toString("hex")}`,
      stateDir: path.join(root, "state"),
    });
    const authority = new AuthorityService({
      stateDir: endpoint.stateDir,
      enableDiskWatcher: false,
    });
    const server = await startAuthorityIpcServer(authority, endpoint);
    const mcp = await createInMemoryStdioMcpClient(endpoint);
    try {
      await mcp.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "headless-test", version: "1.0.0" },
      });
      await mcp.notify("notifications/initialized");

      const whole = await callTool(mcp, "window_look", {});
      expect(whole.result?.["isError"]).toBe(true);
      expect(errorText(whole)).toContain("No window is open");

      const region = await callTool(mcp, "window_look", { region: "editor" });
      expect(region.result?.["isError"]).toBe(true);
      expect(errorText(region)).toContain("No window is open");
    } finally {
      await mcp.close();
      await server.close();
      await authority.close();
      await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

describe("window_look regions and resizing in the running window", () => {
  let root: string;
  let folder: string;
  let app: ElectronApplication;
  let page: Page;
  let mcp: InMemoryMcpClient;

  async function ask(name: string, args: Record<string, unknown> = {}) {
    const reply = await callTool(mcp, name, args);
    expect(reply.result?.["isError"], errorText(reply)).not.toBe(true);
    return reply.result?.["structuredContent"] as Record<string, unknown>;
  }

  async function look(args: Record<string, unknown> = {}) {
    const { picturePath } = (await ask("window_look", args)) as { picturePath: string };
    const bytes = await fs.readFile(picturePath);
    return { picturePath, bytes, size: await readPngSize(picturePath) };
  }

  async function lookRefused(args: Record<string, unknown>) {
    const reply = await callTool(mcp, "window_look", args);
    expect(reply.result?.["isError"]).toBe(true);
    return errorText(reply);
  }

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-window-look-")));
    folder = path.join(root, "workspace");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "plain.txt"), "one\ntwo\nthree\n");
    await fs.writeFile(path.join(folder, "notes.md"), MARKDOWN_SAMPLE);
    await fs.writeFile(path.join(folder, "page.html"), HTML_SAMPLE);
    await fs.writeFile(path.join(folder, "dot.png"), Buffer.from(ONE_PIXEL_PNG, "base64"));

    const endpoint = resolveLocalIpcEndpoint({
      profile: `look${crypto.randomBytes(4).toString("hex")}`,
      stateDir: path.join(root, "state"),
    });
    app = await launchHiddenDesktopApp({
      profile: endpoint.profile,
      stateDir: endpoint.stateDir,
      openFolderPath: folder,
    });
    app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
    page = await app.firstWindow();
    await page.waitForSelector(READY_WINDOW_SELECTOR);
    ({ agent: mcp } = await connectAgentInT3Code(endpoint, root, folder));
    await page.getByRole("button", { name: "Write to the agent" }).waitFor();
  });

  afterEach(async () => {
    await mcp.close();
    await app.close();
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  it("captures whole window, named regions, close-up, isolated HTML preview, and split sheets", async () => {
    const mdPath = path.join(folder, "notes.md");
    const mdFile = (await ask("editor_open", { filePath: mdPath }))["file"] as { uri: string };
    await ask("window_act", { action: { kind: "change_view", uri: mdFile.uri, view: "both" } });

    const wholeDefault = await look();
    const wholeExplicit = await look({ region: "window" });
    expect(wholeExplicit.size).toEqual(wholeDefault.size);
    expect(wholeDefault.size.width).toBeLessThanOrEqual(1_600);

    const wholeFull = await look({ region: "window", maxWidth: 3_840 });
    const fileList = await look({ region: "file_list", maxWidth: 3_840 });
    expect(fileList.size.width).toBeGreaterThan(0);
    expect(fileList.size.width).toBeLessThan(wholeFull.size.width / 2);

    const sheet = await look({ region: "sheet", maxWidth: 3_840 });
    expect(sheet.size.width).toBeLessThan(wholeFull.size.width);
    expect(sheet.size.height).toBeLessThan(wholeFull.size.height);

    const editor = await look({ region: "editor", maxWidth: 3_840 });
    const preview = await look({ region: "preview", maxWidth: 3_840 });
    expect(editor.size.width).toBeLessThan(sheet.size.width);
    expect(preview.size.width).toBeLessThan(sheet.size.width);
    expect(editor.size.width + preview.size.width).toBeLessThanOrEqual(sheet.size.width + 4);
    expect(editor.bytes.equals(preview.bytes)).toBe(false);

    await ask("window_act", { action: { kind: "change_view", uri: mdFile.uri, view: "text" } });
    expect(await lookRefused({ region: "preview" })).toContain("text-only");
    const editorOnly = await look({ region: "editor", maxWidth: 3_840 });
    expect(editorOnly.size.width).toBeGreaterThan(editor.size.width);

    await ask("window_act", { action: { kind: "change_view", uri: mdFile.uri, view: "preview" } });
    expect(await lookRefused({ region: "editor" })).toContain("preview-only");
    const previewOnly = await look({ region: "preview", maxWidth: 3_840 });
    expect(previewOnly.size.width).toBeGreaterThan(preview.size.width);

    await ask("window_act", { action: { kind: "close_up", uri: mdFile.uri } });
    const closeUpPreview = await look({ region: "preview", maxWidth: 3_840 });
    expect(closeUpPreview.size.width).toBeGreaterThan(previewOnly.size.width);
    expect(closeUpPreview.size.height).toBeLessThan(wholeFull.size.height);

    await ask("window_act", {
      action: { kind: "close_up", uri: mdFile.uri, zoom: 2, middle: { x: 0.5, y: 0.5 } },
    });
    const zoomedCloseUpPreview = await look({ region: "preview", maxWidth: 3_840 });
    expect(zoomedCloseUpPreview.size).toEqual(closeUpPreview.size);
    expect(zoomedCloseUpPreview.size.height).toBeLessThan(wholeFull.size.height);

    expect(await lookRefused({ region: "editor" })).toContain("close-up");
    expect(await lookRefused({ region: "file_list" })).toContain("close-up");
    await ask("window_act", { action: { kind: "close_up", uri: null } });
    await ask("window_act", { action: { kind: "put_away", uri: mdFile.uri } });

    const htmlPath = path.join(folder, "page.html");
    const htmlFile = (await ask("editor_open", { filePath: htmlPath }))["file"] as { uri: string };
    await ask("window_act", {
      action: { kind: "change_view", uri: htmlFile.uri, view: "preview" },
    });
    const htmlPreview = await look({ region: "preview", uri: htmlFile.uri, maxWidth: 3_840 });
    expect(htmlPreview.size.width).toBeLessThan(wholeFull.size.width);
    expect(htmlPreview.size.height).toBeLessThan(wholeFull.size.height);
    expect(htmlPreview.bytes.equals(previewOnly.bytes)).toBe(false);
    const sandboxAttr = await page.locator("iframe").getAttribute("sandbox");
    expect(sandboxAttr).toBe("allow-scripts");

    const pngPath = path.join(folder, "dot.png");
    const pngFile = (await ask("editor_open", { filePath: pngPath }))["file"] as { uri: string };
    const pngPreview = await look({ region: "preview", uri: pngFile.uri, maxWidth: 3_840 });
    expect(pngPreview.size.width).toBeLessThan(wholeFull.size.width);
    expect(await lookRefused({ region: "editor", uri: pngFile.uri })).toContain("not a text file");

    const plainPath = path.join(folder, "plain.txt");
    const plainFile = (await ask("editor_open", { filePath: plainPath }))["file"] as {
      uri: string;
    };
    await ask("window_act", {
      action: { kind: "show", uri: mdFile.uri, at: "right" },
    });
    await ask("window_act", { action: { kind: "share_window", leftPart: 0.35 } });

    const leftSheet = await look({ region: "sheet", uri: plainFile.uri, maxWidth: 3_840 });
    const leftSheetImplicit = await look({ uri: plainFile.uri, maxWidth: 3_840 });
    const rightSheet = await look({ region: "sheet", uri: mdFile.uri, maxWidth: 3_840 });
    expect(leftSheetImplicit.size).toEqual(leftSheet.size);
    expect(leftSheet.size.width).toBeLessThan(rightSheet.size.width);

    const leftEditor = await look({ region: "editor", uri: plainFile.uri, maxWidth: 3_840 });
    const rightPreview = await look({ region: "preview", uri: mdFile.uri, maxWidth: 3_840 });
    expect(leftEditor.size.width).toBeLessThanOrEqual(leftSheet.size.width + 2);
    expect(rightPreview.size.width).toBeLessThanOrEqual(rightSheet.size.width + 2);
    expect(await lookRefused({ region: "preview", uri: plainFile.uri })).toContain("no preview");
  });

  it("caps output width with maxWidth without upscaling, and reports clear errors for hidden regions", async () => {
    const plainPath = path.join(folder, "plain.txt");
    const mdPath = path.join(folder, "notes.md");
    const plainFile = (await ask("editor_open", { filePath: plainPath }))["file"] as {
      uri: string;
    };
    await ask("window_act", { action: { kind: "put_away", uri: plainFile.uri } });
    const mdFile = (await ask("editor_open", { filePath: mdPath }))["file"] as { uri: string };

    const whole = await look();
    const scaled = await look({ maxWidth: 400 });
    expect(scaled.size.width).toBe(400);
    expect(scaled.size.height).toBeLessThan(whole.size.height);

    const fileListNatural = await look({ region: "file_list" });
    const fileListCappedHigh = await look({ region: "file_list", maxWidth: 1_600 });
    expect(fileListCappedHigh.size).toEqual(fileListNatural.size);
    expect(fileListCappedHigh.size.width).toBeLessThan(1_600);

    const fileListScaled = await look({ region: "file_list", maxWidth: 120 });
    expect(fileListScaled.size.width).toBe(120);
    expect(fileListScaled.size.height).toBeLessThan(fileListNatural.size.height);

    expect(await lookRefused({ region: "sheet", uri: plainFile.uri })).toContain("stash");
    expect(
      await lookRefused({
        region: "sheet",
        uri: pathToFileURL(path.join(folder, "missing.txt")).href,
      }),
    ).toContain("not open");
    expect(await lookRefused({ region: "window", uri: mdFile.uri })).toContain("cannot be used");
    expect(await lookRefused({ region: "file_list", uri: mdFile.uri })).toContain("cannot be used");

    await ask("window_act", { action: { kind: "stash", isOpen: true } });
    expect(await lookRefused({ region: "sheet" })).toContain("stash is open");
    await ask("window_act", { action: { kind: "stash", isOpen: false } });

    await ask("window_act", {
      action: { kind: "change_settings", settings: { filesOpen: false } },
    });
    expect(await lookRefused({ region: "file_list" })).toContain("file list is closed");

    const invalidLow = await callTool(mcp, "window_look", { maxWidth: 10 });
    expect(invalidLow.error !== undefined || invalidLow.result?.["isError"] === true).toBe(true);
    const invalidHigh = await callTool(mcp, "window_look", { maxWidth: 10_000 });
    expect(invalidHigh.error !== undefined || invalidHigh.result?.["isError"] === true).toBe(true);
  });
});
