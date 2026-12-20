import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "@playwright/test";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { AuthorityIpcClient, resolveLocalIpcEndpoint } from "../packages/authority/src/index.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DESKTOP_MAIN_ENTRY = path.join(REPO_ROOT, "apps/desktop/src/main.ts");
const tempRoots: string[] = [];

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

function buildCleanElectronEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "ELECTRON_RUN_AS_NODE") {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("Electron 46 desktop shell E2E", () => {
  it("opens, edits, saves, pools 5k lines, co-edits live over local IPC, handles disk conflict, and survives mid-IME remote edit", async () => {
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

    const profile = `e2e${crypto.randomBytes(4).toString("hex")}`;
    const endpoint = resolveLocalIpcEndpoint({ profile, stateDir });
    const app = await electron.launch({
      args: [DESKTOP_MAIN_ENTRY],
      cwd: REPO_ROOT,
      env: buildCleanElectronEnv({
        IRUDD_HEADLESS_TEST: "1",
        IRUDD_PROFILE: endpoint.profile,
        IRUDD_STATE_DIR: endpoint.stateDir,
        IRUDD_SOCKET_PATH: endpoint.socketPath,
        IRUDD_SECRET_PATH: endpoint.secretPath,
        IRUDD_OPEN_FILE: filePath,
      }),
    });

    const agentClient = new AuthorityIpcClient({
      endpoint,
      clientName: "e2e-agent",
      role: "agent",
    });

    try {
      const page = await app.firstWindow();
      await page.waitForSelector("#editorHost");
      await waitForCondition(async () => {
        const text = await page.locator(".irudd-editor-line-text").first().textContent();
        return text === "alpha";
      });

      const firstRow = page.locator(".irudd-editor-line-text").first();
      await firstRow.click({ position: { x: 1, y: 10 } });
      await page.keyboard.type("HELLO ");
      await waitForCondition(async () => {
        const text = await page.locator(".irudd-editor-line-text").first().textContent();
        return text === "HELLO alpha";
      });

      await page.click("#saveButton");
      await waitForCondition(
        async () => (await fs.readFile(filePath, "utf8")) === "HELLO alpha\nbeta\ngamma\n",
      );

      const state = await agentClient.getEditorState();
      expect(state.windowAttached).toBe(true);
      expect(state.viewport?.visibleLines[0]?.text).toBe("HELLO alpha");
      const activeUri = state.activeUri!;

      const agentEdit = await agentClient.editBuffer({
        uri: activeUri,
        baseRev: state.buffers[0]!.rev,
        edits: [{ kind: "match", oldText: "gamma", newText: "GAMMA_LIVE" }],
      });
      expect(agentEdit.applied).toBe(true);
      expect(agentEdit.saved).toBe(false);

      await waitForCondition(async () => {
        const lines = await page.locator(".irudd-editor-line-text").allTextContents();
        return lines.includes("GAMMA_LIVE");
      });

      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "漢",
        selectionStart: 1,
        selectionEnd: 1,
      });
      const revBeforeRemote = (await agentClient.getEditorState()).buffers[0]!.rev;
      await agentClient.editBuffer({
        uri: activeUri,
        baseRev: revBeforeRemote,
        edits: [{ kind: "match", oldText: "GAMMA_LIVE", newText: "GAMMA_REMOTE" }],
      });
      await cdp.send("Input.insertText", { text: "漢字" });
      await waitForCondition(async () => {
        const snap = await agentClient.getBufferSnapshot(activeUri);
        return Boolean(snap?.content.includes("漢字") && snap?.content.includes("GAMMA_REMOTE"));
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

      await agentClient.openFile(bigFilePath);
      await waitForCondition(async () => {
        const firstLine = await page.locator(".irudd-editor-line-text").first().textContent();
        return firstLine === "line-1-content";
      });
      const renderedRows = await page.locator(".irudd-editor-row").count();
      expect(renderedRows).toBeLessThan(120);
      expect(renderedRows).toBeGreaterThan(10);
    } finally {
      agentClient.close();
      await app.close();
    }
  });
});
