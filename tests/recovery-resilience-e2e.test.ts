import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { AuthorityIpcClient, StateDatabase, resolveLocalIpcEndpoint } from "@irudd-text/authority";
import {
  callTool,
  createInMemoryStdioMcpClient,
} from "../simulation/fakes/in-memory-mcp-client.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const tempRoots: string[] = [];
const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";
const STEP_TIMEOUT_MS = 8_000;
const WRITE_BLOCKING_TABLES = [
  "recovery_buffers",
  "recovery_edits",
  "window_state",
  "folders",
  "questions",
] as const;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = STEP_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Timed out waiting for desktop recovery E2E condition.");
}

const APP_WRITE_LOCK_TIMEOUT_MS = 5_000;

function setDiskFullTriggers(databasePath: string, enabled: boolean): void {
  const raw = new DatabaseSync(databasePath, { timeout: APP_WRITE_LOCK_TIMEOUT_MS });
  try {
    raw.exec("BEGIN IMMEDIATE;");
    for (const table of WRITE_BLOCKING_TABLES) {
      for (const action of ["INSERT", "UPDATE", "DELETE"] as const) {
        if (enabled) {
          raw.exec(
            `CREATE TRIGGER IF NOT EXISTS block_${table}_${action} BEFORE ${action} ON ${table} BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;`,
          );
        } else {
          raw.exec(`DROP TRIGGER IF EXISTS block_${table}_${action};`);
        }
      }
    }
    raw.exec("COMMIT;");
  } finally {
    raw.close();
  }
}

afterAll(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("recovery database resilience in the desktop app", () => {
  it.concurrent("starts with a damaged database, keeps the damaged files, and tells the user", async () => {
    const root = await makeTempDir("irudd-damaged-e2e-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "notes.txt");
    await fs.mkdir(stateDir, { recursive: true });
    await fs.writeFile(filePath, "hello\n", "utf8");

    const dbPath = path.join(stateDir, "authority.sqlite");
    const corruptMain = Buffer.from("damaged recovery database contents");
    const corruptWal = Buffer.from("damaged wal contents");
    const corruptShm = Buffer.from("damaged shm contents");
    await fs.writeFile(dbPath, corruptMain);
    await fs.writeFile(`${dbPath}-wal`, corruptWal);
    await fs.writeFile(`${dbPath}-shm`, corruptShm);

    const profile = `dmg${crypto.randomBytes(4).toString("hex")}`;
    const endpoint = resolveLocalIpcEndpoint({ profile, stateDir });
    const app = await launchHiddenDesktopApp({
      profile: endpoint.profile,
      stateDir: endpoint.stateDir,
      openFilePath: filePath,
    });
    const agentClient = new AuthorityIpcClient({
      endpoint,
      clientName: "damaged-e2e",
      role: "agent",
    });

    try {
      const page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);

      const alert = page.getByRole("alert").filter({ hasText: /recovery file was damaged/i });
      await waitForCondition(() => alert.isVisible());

      const state = await agentClient.call("getEditorState", {});
      const copyPath = state.recovery?.damagedCopyPath;
      expect(copyPath).toBeDefined();
      expect(await alert.textContent()).toContain(copyPath!);
      expect(await fs.readFile(copyPath!)).toEqual(corruptMain);
      expect(await fs.readFile(`${copyPath!}-wal`)).toEqual(corruptWal);
      expect(await fs.stat(`${copyPath!}-shm`)).toBeDefined();

      const sheet = page.getByRole("region", { name: "notes.txt", exact: true });
      await sheet
        .locator(".irudd-editor-line-text")
        .first()
        .click({ position: { x: 1, y: 12 } });
      await page.keyboard.type("NEW ");
      await page.keyboard.press(`${MOD_KEY}+s`);
      await waitForCondition(async () => (await fs.readFile(filePath, "utf8")) === "NEW hello\n");

      await alert.getByRole("button", { name: "Hide" }).click();
      await waitForCondition(async () => (await alert.count()) === 0);
    } finally {
      agentClient.close();
      await app.close();
    }
  });

  it.concurrent("keeps edits and saves working when the recovery database is full and warns the user", async () => {
    const root = await makeTempDir("irudd-full-e2e-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "work.txt");
    await fs.writeFile(filePath, "start\n", "utf8");

    const dbPath = path.join(stateDir, "authority.sqlite");
    const initialDb = new StateDatabase(dbPath);
    initialDb.close();
    setDiskFullTriggers(dbPath, true);

    const profile = `ful${crypto.randomBytes(4).toString("hex")}`;
    const endpoint = resolveLocalIpcEndpoint({ profile, stateDir });
    const app = await launchHiddenDesktopApp({
      profile: endpoint.profile,
      stateDir: endpoint.stateDir,
      openFilePath: filePath,
    });
    const mcp = await createInMemoryStdioMcpClient(endpoint);
    const agentClient = new AuthorityIpcClient({
      endpoint,
      clientName: "full-e2e",
      role: "agent",
    });

    try {
      const init = await mcp.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "e2e-agent", version: "1.0.0" },
      });
      expect(init.error).toBeUndefined();
      await mcp.notify("notifications/initialized");

      const page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);

      const sheet = page.getByRole("region", { name: "work.txt", exact: true });
      await sheet
        .locator(".irudd-editor-line-text")
        .first()
        .click({ position: { x: 1, y: 12 } });
      await page.keyboard.type("EDITED ");

      const warning = page
        .getByRole("alert")
        .filter({ hasText: /Unsaved work is not being protected/i });
      await waitForCondition(() => warning.isVisible());

      await page.keyboard.press(`${MOD_KEY}+s`);
      await waitForCondition(
        async () => (await fs.readFile(filePath, "utf8")) === "EDITED start\n",
      );

      const state = await agentClient.call("getEditorState", {});
      const buffer = state.buffers[0]!;
      const agentEdit = await callTool(mcp, "buffer_edit", {
        uri: buffer.uri,
        loadId: buffer.loadId,
        baseRev: buffer.rev,
        edits: [{ kind: "match", oldText: "start", newText: "DONE" }],
      });
      expect(agentEdit.result?.["isError"]).not.toBe(true);
      expect(agentEdit.result?.["structuredContent"]).toMatchObject({ applied: true });

      const agentSave = await callTool(mcp, "buffer_save", { uri: buffer.uri });
      expect(agentSave.result?.["isError"]).not.toBe(true);
      expect(agentSave.result?.["structuredContent"]).toMatchObject({ saved: true });
      expect(await fs.readFile(filePath, "utf8")).toBe("EDITED DONE\n");

      setDiskFullTriggers(dbPath, false);
      await page.keyboard.type("!");
      await waitForCondition(async () => (await warning.count()) === 0);
    } finally {
      await mcp.close();
      agentClient.close();
      await app.close();
    }
  });
});
