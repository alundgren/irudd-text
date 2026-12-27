import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { EditorStateSnapshot, PersistedFolderRecord } from "@irudd-text/authority";
import { filePathToDocumentUri } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import type { ElectronApplication, Page } from "@playwright/test";
import { describe, expect, it } from "vite-plus/test";
import { resolveDefaultDialogDirectory } from "../apps/desktop/src/main/dialog-paths.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const STEP_TIMEOUT_MS = 8_000;

type DialogState = Pick<EditorStateSnapshot, "folders" | "buffers" | "activeUri" | "arrangement">;

function folderRecord(
  folderId: string,
  rootPath: string,
  openedAtMs: number,
): PersistedFolderRecord {
  return {
    folderId,
    rootPath,
    rootUri: filePathToDocumentUri(rootPath),
    openedAtMs,
  };
}

function bufferSummary(uri: DocumentUri): EditorStateSnapshot["buffers"][number] {
  return {
    uri,
    loadId: "load-1",
    rev: 1,
    lineCount: 1,
    dirty: false,
    readOnly: false,
    hasDiskConflict: false,
  };
}

function existingSet(directories: readonly string[]): (dirPath: string) => Promise<boolean> {
  const normalized = new Set(
    directories.map((dir) =>
      process.platform === "win32" ? path.resolve(dir).toLowerCase() : path.resolve(dir),
    ),
  );
  return (dirPath) => {
    const key =
      process.platform === "win32" ? path.resolve(dirPath).toLowerCase() : path.resolve(dirPath);
    return Promise.resolve(normalized.has(key));
  };
}

async function captureOpenDialogPath(
  app: ElectronApplication,
  chosen: string | undefined,
): Promise<void> {
  await app.evaluate(({ dialog }, target) => {
    const store = globalThis as { __capturedDialogDefaultPath?: string | undefined };
    store.__capturedDialogDefaultPath = undefined;
    dialog.showOpenDialog = (...args: unknown[]) => {
      const options = args.at(-1) as { readonly defaultPath?: string | undefined } | undefined;
      store.__capturedDialogDefaultPath = options?.defaultPath;
      return Promise.resolve(
        target === undefined
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [target] },
      );
    };
  }, chosen);
}

async function captureSaveDialogPath(
  app: ElectronApplication,
  chosen: string | undefined,
): Promise<void> {
  await app.evaluate(({ dialog }, target) => {
    const store = globalThis as { __capturedDialogDefaultPath?: string | undefined };
    store.__capturedDialogDefaultPath = undefined;
    dialog.showSaveDialog = (...args: unknown[]) => {
      const options = args.at(-1) as { readonly defaultPath?: string | undefined } | undefined;
      store.__capturedDialogDefaultPath = options?.defaultPath;
      return Promise.resolve(
        target === undefined
          ? { canceled: true, filePath: "" }
          : { canceled: false, filePath: target },
      );
    };
  }, chosen);
}

function readCapturedDialogPath(app: ElectronApplication): Promise<string | undefined> {
  return app.evaluate(() => {
    const store = globalThis as { __capturedDialogDefaultPath?: string | undefined };
    return store.__capturedDialogDefaultPath;
  });
}

async function waitForCapturedDialogPath(app: ElectronApplication): Promise<string | undefined> {
  await expect.poll(() => readCapturedDialogPath(app)).toBeDefined();
  return readCapturedDialogPath(app);
}

describe("dialog default paths", () => {
  it("opens the folder picker in the parent of the currently open folder", async () => {
    const homeDir = path.resolve(os.tmpdir(), "irudd-dialog-home");
    const projectsDir = path.join(homeDir, "projects");
    const olderDir = path.join(homeDir, "archive");
    const openFolder = path.join(projectsDir, "alpha");
    const newerFolder = path.join(olderDir, "beta");
    const state: DialogState = {
      folders: [folderRecord("f-alpha", openFolder, 100), folderRecord("f-beta", newerFolder, 200)],
      buffers: [],
      arrangement: {
        folderId: "f-alpha",
        sheets: [],
        shown: [],
        share: 0.5,
        drafts: [],
      },
    };
    const resolved = await resolveDefaultDialogDirectory({
      kind: "openFolder",
      state,
      homeDir,
      isDirectory: existingSet([homeDir, projectsDir, olderDir, openFolder, newerFolder]),
    });
    expect(resolved).toBe(projectsDir);
  });

  it("keeps the home folder itself instead of climbing above it", async () => {
    const homeDir = path.resolve(os.tmpdir(), "irudd-dialog-home-self");
    const state: DialogState = {
      folders: [folderRecord("f-home", homeDir, 100)],
      buffers: [],
      arrangement: {
        folderId: "f-home",
        sheets: [],
        shown: [],
        share: 0.5,
        drafts: [],
      },
    };
    const resolved = await resolveDefaultDialogDirectory({
      kind: "openFolder",
      state,
      homeDir,
      isDirectory: existingSet([homeDir]),
    });
    expect(resolved).toBe(homeDir);
  });

  it("uses the most recently opened folder when no arrangement is loaded", async () => {
    const homeDir = path.resolve(os.tmpdir(), "irudd-dialog-recent");
    const workDir = path.join(homeDir, "work");
    const notesDir = path.join(homeDir, "notes");
    const state: DialogState = {
      folders: [
        folderRecord("f-work", path.join(workDir, "one"), 100),
        folderRecord("f-notes", path.join(notesDir, "vault"), 250),
      ],
      buffers: [],
    };
    const resolved = await resolveDefaultDialogDirectory({
      kind: "openFolder",
      state,
      homeDir,
      isDirectory: existingSet([homeDir, workDir, notesDir]),
    });
    expect(resolved).toBe(notesDir);
  });

  it("walks up to the nearest existing ancestor when a remembered directory was removed", async () => {
    const homeDir = path.resolve(os.tmpdir(), "irudd-dialog-walk");
    const existingParent = path.join(homeDir, "workspace");
    const missingNested = path.join(existingParent, "deleted", "project");
    const state: DialogState = {
      folders: [folderRecord("f-gone", missingNested, 100)],
      buffers: [],
    };
    const resolved = await resolveDefaultDialogDirectory({
      kind: "openFolder",
      state,
      homeDir,
      isDirectory: existingSet([homeDir, existingParent]),
    });
    expect(resolved).toBe(existingParent);
  });

  it("starts open-file dialogs in the active file directory, then the open folder, then last file directory", async () => {
    const homeDir = path.resolve(os.tmpdir(), "irudd-dialog-open-file");
    const openFolder = path.join(homeDir, "repo");
    const subDir = path.join(openFolder, "src");
    const lastDir = path.join(homeDir, "scratch");
    const isDirectory = existingSet([homeDir, openFolder, subDir, lastDir]);

    const fromActiveFile = await resolveDefaultDialogDirectory({
      kind: "openFile",
      state: {
        folders: [folderRecord("f-repo", openFolder, 100)],
        buffers: [],
        activeUri: filePathToDocumentUri(path.join(subDir, "main.ts")),
        arrangement: { folderId: "f-repo", sheets: [], shown: [], share: 0.5, drafts: [] },
      },
      lastFileDirectory: lastDir,
      homeDir,
      isDirectory,
    });
    expect(fromActiveFile).toBe(subDir);

    const fromOpenFolder = await resolveDefaultDialogDirectory({
      kind: "openFile",
      state: {
        folders: [folderRecord("f-repo", openFolder, 100)],
        buffers: [],
        activeUri: "untitled:1" as DocumentUri,
        arrangement: { folderId: "f-repo", sheets: [], shown: [], share: 0.5, drafts: [] },
      },
      lastFileDirectory: lastDir,
      homeDir,
      isDirectory,
    });
    expect(fromOpenFolder).toBe(openFolder);

    const fromLastFileDir = await resolveDefaultDialogDirectory({
      kind: "openFile",
      state: { folders: [], buffers: [] },
      lastFileDirectory: lastDir,
      homeDir,
      isDirectory,
    });
    expect(fromLastFileDir).toBe(lastDir);
  });

  it("starts save dialogs in the open folder, falling back to last file directory, open buffers, and home", async () => {
    const homeDir = path.resolve(os.tmpdir(), "irudd-dialog-save");
    const openFolder = path.join(homeDir, "repo");
    const lastDir = path.join(homeDir, "drafts");
    const bufferDir = path.join(homeDir, "notes");
    const isDirectory = existingSet([homeDir, openFolder, lastDir, bufferDir]);

    expect(
      await resolveDefaultDialogDirectory({
        kind: "saveFile",
        state: {
          folders: [folderRecord("f-repo", openFolder, 100)],
          buffers: [bufferSummary(filePathToDocumentUri(path.join(bufferDir, "a.md")))],
          arrangement: { folderId: "f-repo", sheets: [], shown: [], share: 0.5, drafts: [] },
        },
        lastFileDirectory: lastDir,
        homeDir,
        isDirectory,
      }),
    ).toBe(openFolder);

    expect(
      await resolveDefaultDialogDirectory({
        kind: "saveFile",
        state: {
          folders: [],
          buffers: [bufferSummary(filePathToDocumentUri(path.join(bufferDir, "a.md")))],
        },
        homeDir,
        isDirectory,
      }),
    ).toBe(bufferDir);

    expect(
      await resolveDefaultDialogDirectory({
        kind: "saveFile",
        state: undefined,
        homeDir,
        isDirectory,
      }),
    ).toBe(homeDir);
  });

  it("remembers the last opened folder across dialogs and restarts in the desktop app", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-dialog-e2e-")));
    const stateDir = path.join(root, "state");
    const alphaParent = path.join(root, "alpha");
    const betaParent = path.join(root, "beta");
    const firstFolder = path.join(alphaParent, "project-one");
    const secondFolder = path.join(betaParent, "project-two");
    const nestedDir = path.join(secondFolder, "sub");
    const nestedFile = path.join(nestedDir, "note.txt");
    await fs.mkdir(firstFolder, { recursive: true });
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.writeFile(nestedFile, "hello\n");

    const profile = `dialog${crypto.randomBytes(4).toString("hex")}`;
    let app: ElectronApplication | undefined;
    try {
      app = await launchHiddenDesktopApp({
        profile,
        stateDir,
        openFolderPath: firstFolder,
      });
      app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
      let page: Page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      await page.getByRole("heading", { name: "project-one" }).waitFor();

      await captureOpenDialogPath(app, secondFolder);
      await page.keyboard.press("ControlOrMeta+Shift+O");
      await page.getByRole("heading", { name: "project-two" }).waitFor();
      expect(await readCapturedDialogPath(app)).toBe(alphaParent);

      await captureOpenDialogPath(app, nestedFile);
      await page.keyboard.press("ControlOrMeta+O");
      await page.getByRole("region", { name: "note.txt", exact: true }).waitFor();
      expect(await readCapturedDialogPath(app)).toBe(secondFolder);

      await captureOpenDialogPath(app, undefined);
      await page.keyboard.press("ControlOrMeta+O");
      expect(await waitForCapturedDialogPath(app)).toBe(nestedDir);

      await page.getByRole("button", { name: "New file", exact: true }).click();
      await page.getByRole("region", { name: "New file", exact: true }).waitFor();
      await captureSaveDialogPath(app, undefined);
      await page.keyboard.press("ControlOrMeta+S");
      expect(await waitForCapturedDialogPath(app)).toBe(secondFolder);

      await app.close();
      app = undefined;

      app = await launchHiddenDesktopApp({
        profile,
        stateDir,
      });
      app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
      page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      await page.getByRole("heading", { name: "project-two" }).waitFor();

      await captureOpenDialogPath(app, undefined);
      await page.keyboard.press("ControlOrMeta+Shift+O");
      expect(await waitForCapturedDialogPath(app)).toBe(betaParent);
    } finally {
      await app?.close();
      await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
