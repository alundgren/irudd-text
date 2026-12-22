import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { AuthorityIpcClient, resolveLocalIpcEndpoint } from "../packages/authority/src/index.ts";
import { launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const tempRoots: string[] = [];
const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 8_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Timed out waiting for desktop E2E condition.");
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function launchDesktopE2e(filePath: string, stateDir: string) {
  const profile = `e2e${crypto.randomBytes(4).toString("hex")}`;
  const endpoint = resolveLocalIpcEndpoint({ profile, stateDir });
  const app = await launchHiddenDesktopApp({
    profile: endpoint.profile,
    stateDir: endpoint.stateDir,
    openFilePath: filePath,
  });
  const agentClient = new AuthorityIpcClient({
    endpoint,
    clientName: "e2e-agent",
    role: "agent",
  });
  return { app, agentClient };
}

async function expectOnlyTheDrawnCaretIsVisible(page: Page): Promise<void> {
  const carets = await page.locator("#editorHost").evaluate((host) => ({
    browserCaretColor: getComputedStyle(host).caretColor,
    drawnCaretCount: Array.from(host.querySelectorAll<HTMLElement>(".irudd-editor-caret")).filter(
      (caret) => caret.style.display !== "none",
    ).length,
  }));
  expect(carets).toEqual({ browserCaretColor: "rgba(0, 0, 0, 0)", drawnCaretCount: 1 });
}

async function expectCaretStaysInViewOnLongLine(page: Page): Promise<void> {
  const readCaretPlacement = () =>
    page.evaluate(() => {
      const host = document.querySelector("#editorHost")!;
      const hostRect = host.getBoundingClientRect();
      const caretRect = document.querySelector(".irudd-editor-caret")!.getBoundingClientRect();
      return {
        scrollLeft: host.scrollLeft,
        caretInView: caretRect.left >= hostRect.left && caretRect.right <= hostRect.right,
      };
    });
  await page.keyboard.insertText("long-unwrapped-line ".repeat(40));
  await waitForCondition(async () => {
    const placement = await readCaretPlacement();
    return placement.scrollLeft > 0 && placement.caretInView;
  });
  await page.keyboard.press("Home");
  await waitForCondition(async () => {
    const placement = await readCaretPlacement();
    return placement.scrollLeft === 0 && placement.caretInView;
  });
}

describe("Electron 46 desktop shell E2E", () => {
  it("handles rapid edit+save, hit-test padding, Enter, undo after agent edit, IME queueing, disk conflict, and 5k-line virtualization", async () => {
    const root = await makeTempDir("irudd-desktop-e2e-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "hello.txt");
    const bigFilePath = path.join(root, "big-5k.txt");
    await fs.writeFile(filePath, "alpha\nbeta\ngamma\n", "utf8");
    const fiveThousandLines = Array.from(
      { length: 5_000 },
      (_, index) => `line-${index + 1}-content`,
    ).join("\n");
    await fs.writeFile(bigFilePath, `${fiveThousandLines}\n`, "utf8");

    const { app, agentClient } = await launchDesktopE2e(filePath, stateDir);

    try {
      const page = await app.firstWindow();
      await page.waitForSelector("#editorHost");
      await waitForCondition(async () => {
        const text = await page.locator(".irudd-editor-line-text").first().textContent();
        return text === "alpha";
      });

      const firstRow = page.locator(".irudd-editor-line-text").first();
      await firstRow.click({ position: { x: 1, y: 18 } });
      await expectOnlyTheDrawnCaretIsVisible(page);
      await page.keyboard.type("HELLO ");
      await page.keyboard.press(`${MOD_KEY}+s`);
      await waitForCondition(
        async () => (await fs.readFile(filePath, "utf8")) === "HELLO alpha\nbeta\ngamma\n",
      );

      await page.keyboard.press("Enter");
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", {
          uri: (await agentClient.call("getEditorState", {})).activeUri!,
        });
        return snap?.content === "HELLO \nalpha\nbeta\ngamma\n";
      });

      const state = await agentClient.call("getEditorState", {});
      expect(state.windowAttached).toBe(true);
      expect(state.viewport?.visibleLines[0]?.text).toBe("HELLO ");
      const activeUri = state.activeUri!;

      const activeBuffer = state.buffers[0]!;
      const agentEdit = await agentClient.call("editBuffer", {
        uri: activeUri,
        loadId: activeBuffer.loadId,
        baseRev: activeBuffer.rev,
        edits: [{ kind: "match", oldText: "gamma", newText: "GAMMA_LIVE" }],
      });
      expect(agentEdit.applied).toBe(true);
      expect(agentEdit.saved).toBe(false);

      await waitForCondition(async () => {
        const lines = await page.locator(".irudd-editor-line-text").allTextContents();
        return lines.includes("GAMMA_LIVE");
      });

      await page.keyboard.press(`${MOD_KEY}+z`);
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", { uri: activeUri });
        return snap?.content === "HELLO alpha\nbeta\nGAMMA_LIVE\n";
      });

      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "漢",
        selectionStart: 1,
        selectionEnd: 1,
      });
      const beforeRemote = (await agentClient.call("getEditorState", {})).buffers[0]!;
      await agentClient.call("editBuffer", {
        uri: activeUri,
        loadId: beforeRemote.loadId,
        baseRev: beforeRemote.rev,
        edits: [{ kind: "match", oldText: "GAMMA_LIVE", newText: "GAMMA_REMOTE" }],
      });
      const linesDuringIme = await page.locator(".irudd-editor-line-text").allTextContents();
      expect(linesDuringIme.includes("GAMMA_LIVE")).toBe(true);

      await cdp.send("Input.insertText", { text: "漢字" });
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", { uri: activeUri });
        const domLines = await page.locator(".irudd-editor-line-text").allTextContents();
        return Boolean(
          snap?.content.includes("漢字") &&
          snap?.content.includes("GAMMA_REMOTE") &&
          domLines.includes("GAMMA_REMOTE"),
        );
      });

      await fs.writeFile(filePath, "EXTERNAL_DISK_CHANGE\n", "utf8");
      await waitForCondition(
        async () => (await page.locator("#conflictBanner").getAttribute("data-visible")) === "true",
      );
      await page.click("#reloadDiskButton");
      await waitForCondition(async () => {
        const firstLine = await page.locator(".irudd-editor-line-text").first().textContent();
        const visible = await page.locator("#conflictBanner").getAttribute("data-visible");
        return firstLine === "EXTERNAL_DISK_CHANGE" && visible === "false";
      });

      const openedBig = await agentClient.call("openFile", {
        path: bigFilePath,
        line: 500,
        column: 1,
      });
      await waitForCondition(async () => {
        const lines = await page.locator(".irudd-editor-line-text").allTextContents();
        return lines.includes("line-500-content");
      });
      const renderedRows = await page.locator(".irudd-editor-row").count();
      expect(renderedRows).toBeLessThan(120);
      expect(renderedRows).toBeGreaterThan(10);

      await page.keyboard.type("AT500 ");
      await waitForCondition(async () => {
        const read = await agentClient.call("readBuffer", {
          uri: openedBig.uri,
          startLine: 500,
          endLine: 500,
        });
        return read.lines[0]?.text === "AT500 line-500-content";
      });

      await page.keyboard.press(`${MOD_KEY}+a`);
      await page.keyboard.press("Backspace");
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", { uri: openedBig.uri });
        return snap?.content === "";
      });

      await page.keyboard.type("CLIP_OK");
      await page.keyboard.press(`${MOD_KEY}+a`);
      await page.keyboard.press(`${MOD_KEY}+c`);
      await waitForCondition(async () => {
        const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
        return copied === "CLIP_OK";
      });
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press(`${MOD_KEY}+v`);
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", { uri: openedBig.uri });
        return snap?.content === "CLIP_OKCLIP_OK";
      });

      await expectCaretStaysInViewOnLongLine(page);
    } finally {
      agentClient.close();
      await app.close();
    }
  });
});
