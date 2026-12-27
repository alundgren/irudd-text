import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ElectronApplication, Page } from "@playwright/test";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { SHELL_CALL_CHANNELS } from "../apps/desktop/src/ipc.contract.ts";
import { windowsPowerShell } from "../apps/desktop/src/main/installation/installation-process.ts";
import { WINDOWS_DEFAULT_FILES_URL } from "../apps/desktop/src/main/installation/windows-installation.ts";
import {
  filePathsIn,
  launchDataFrom,
  openLaunchedFiles,
} from "../apps/desktop/src/main/launched-files.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";
import { packageWindowsLaunchers } from "../tools/package-windows-launcher.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const exec = promisify(execFile);

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-from-system-"));
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function launch(
  launchArguments: readonly string[],
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await launchHiddenDesktopApp({
    profile: `sys${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(await makeTempDir(), "state"),
    launchArguments,
  });
  onTestFinished(() => app.close());
  const page = await app.firstWindow();
  await page.waitForSelector(READY_WINDOW_SELECTOR);
  return { app, page };
}

function openFromAnotherLaunch(app: ElectronApplication, launchData: unknown): Promise<boolean> {
  return app.evaluate(
    ({ app: electronApp }, data) => electronApp.emit("second-instance", {}, [], "", data),
    launchData,
  );
}

describe("files the system asks the app to open", () => {
  it("takes files from the command line and leaves switches out", () => {
    const folder = path.resolve(os.tmpdir(), "notes");
    const elsewhere = path.resolve(os.tmpdir(), "with space", "ö.html");
    expect(launchDataFrom(["--inspect=0", "plan.md", "", elsewhere], folder)).toEqual({
      filePaths: [path.join(folder, "plan.md"), elsewhere],
    });
  });

  it("ignores launch data it does not know", () => {
    for (const data of [
      undefined,
      null,
      "plan.md",
      {},
      { filePaths: [1] },
      { filePaths: ["--inspect=0"] },
      { filePaths: ["plan.md"] },
    ]) {
      expect(filePathsIn(data)).toEqual([]);
    }
  });

  it("never shows a file that loads too late", async () => {
    const slow = path.join(await makeTempDir(), "slow.txt");
    await fs.writeFile(slow, "slow\n");
    const controller = new AbortController();
    const shown: unknown[] = [];
    const problems: string[] = [];
    const client = {
      call: (_method: string, params: { readonly activate?: boolean }) => {
        if (params.activate === false) {
          controller.abort();
          return new Promise(() => undefined);
        }
        shown.push(params);
        return Promise.resolve();
      },
    } as unknown as Parameters<typeof openLaunchedFiles>[0];
    await openLaunchedFiles(client, [slow], (problem) => problems.push(problem), controller.signal);
    expect(problems).toEqual(["slow.txt took too long to open. Open it again."]);
    expect(shown).toEqual([]);
  });

  it("opens the file it was started with, then one from a second launch", async () => {
    const folder = await makeTempDir();
    const first = path.join(folder, "first file.txt");
    const second = path.join(folder, "zweite ö.txt");
    await fs.writeFile(first, "one\n");
    await fs.writeFile(second, "two\n");

    const { app, page } = await launch([first]);
    await page.getByRole("region", { name: "first file.txt", exact: true }).waitFor();
    expect(await app.evaluate(() => process.cwd())).toBe(os.homedir());

    await openFromAnotherLaunch(app, launchDataFrom([second], folder));
    await page.getByRole("region", { name: "zweite ö.txt", exact: true }).waitFor();
  });

  it("says so when the file is gone, at the start and later", async () => {
    const folder = await makeTempDir();
    const { app, page } = await launch([
      path.join(folder, "gone.md"),
      path.join(folder, "lost.md"),
    ]);
    await page
      .getByText("gone.md could not be found. It may have been moved or deleted.")
      .waitFor();
    await page.getByText("lost.md could not be found.").waitFor();

    await openFromAnotherLaunch(app, launchDataFrom(["also gone.md"], folder));
    await page.getByText("also gone.md could not be found.").waitFor();
  });

  it("passes a file that arrives while quitting on to the next start", async () => {
    const folder = await makeTempDir();
    const record = path.join(folder, "relaunch.json");
    const late = path.join(folder, "late.md");
    const { app } = await launch([]);
    const closed = app.waitForEvent("close");
    await app.evaluate(
      ({ app: electronApp }, { recordPath, data }) => {
        electronApp.relaunch = (options) => {
          process
            .getBuiltinModule("node:fs")
            .writeFileSync(recordPath, JSON.stringify(options?.args));
        };
        setImmediate(() => {
          electronApp.quit();
          electronApp.emit("second-instance", {}, [], "", data);
        });
      },
      { recordPath: record, data: launchDataFrom([late], folder) },
    );
    await closed;
    const args = JSON.parse(await fs.readFile(record, "utf8")) as readonly string[];
    expect(args.at(-1)).toBe(late);
    expect(path.isAbsolute(args[0]!)).toBe(true);
  });

  it("offers the Windows settings for default files only in an app Windows knows", async () => {
    const { app, page } = await launch([]);
    const choose = page.getByRole("button", { name: "Choose file types" });
    const openSettings = async (): Promise<void> => {
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("group", { name: "Text size" }).waitFor();
    };
    await openSettings();
    expect(await choose.count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.getByRole("group", { name: "Text size" }).waitFor({ state: "detached" });

    await app.evaluate(({ ipcMain, shell }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => true);
      shell.openExternal = () => {
        shell.openExternal = (url) => {
          (globalThis as { openedUrl?: string }).openedUrl = url;
          return Promise.resolve();
        };
        return Promise.reject(new Error("0x2"));
      };
    }, SHELL_CALL_CHANNELS.canChooseDefaultFiles);
    await openSettings();
    await choose.click();
    const failure = page.getByText("Windows Settings did not open.");
    await failure.waitFor();
    await choose.click();
    await failure.waitFor({ state: "detached" });
    await expect
      .poll(() => app.evaluate(() => (globalThis as { openedUrl?: string }).openedUrl))
      .toBe(WINDOWS_DEFAULT_FILES_URL);
  });
});

describe.runIf(process.platform === "win32")("Windows file registration", () => {
  async function prepareRegistration() {
    const root = path.join(await makeTempDir(), "with space");
    const backup = path.join(root, "backup");
    await fs.mkdir(backup, { recursive: true });
    await packageWindowsLaunchers(
      path.join(REPO_ROOT, "tools/windows-launcher.cs"),
      root,
      path.join(REPO_ROOT, "apps/desktop/icons/icon.ico"),
    );
    const software = `Software\\irudd-text-test-${crypto.randomBytes(4).toString("hex")}`;
    onTestFinished(async () => {
      await exec("reg.exe", ["delete", `HKCU\\${software}`, "/f"]).catch(() => undefined);
    });
    return {
      software,
      command: `"${path.join(root, "irudd-text.exe")}" "%1"`,
      add: (key: string, name: string, text: string) =>
        exec("reg.exe", ["add", `HKCU\\${software}\\${key}`, "/v", name, "/d", text, "/f"]),
      addDefault: (key: string, text: string) =>
        exec("reg.exe", ["add", `HKCU\\${software}\\${key}`, "/ve", "/d", text, "/f"]),
      integrate: (action: "apply" | "restore") =>
        exec(windowsPowerShell(), [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          path.join(REPO_ROOT, "tools/windows-integration.ps1"),
          "-Root",
          root,
          "-Backup",
          backup,
          "-Action",
          action,
          "-ShortcutDirectory",
          path.join(root, "programs"),
          "-SoftwareKey",
          software,
        ]),
      read: () => readRegistryTree(`HKEY_CURRENT_USER\\${software}`),
    };
  }

  async function readRegistryTree(top: string): Promise<Record<string, Record<string, string>>> {
    const { stdout } = await exec("reg.exe", ["query", top, "/s"]);
    const keys: Record<string, Record<string, string>> = {};
    let values: Record<string, string> = {};
    for (const line of stdout.split(/\r?\n/)) {
      const [, name, text] = /^ {4}(.+?) {4}REG_SZ(?: {4}(.*))?$/.exec(line) ?? [];
      if (line.startsWith(`${top}\\`)) {
        values = {};
        keys[line.slice(top.length + 1)] = values;
      } else if (name !== undefined) {
        values[name === "(Default)" ? "" : name] = text ?? "";
      }
    }
    return keys;
  }

  const APP_NAME_IN_WINDOWS = new URL(WINDOWS_DEFAULT_FILES_URL).searchParams.get(
    "registeredAppUser",
  )!;

  it("offers the app for its files without taking them over, and can be taken back", async () => {
    const { software, command, add, integrate, read } = await prepareRegistration();
    await add("Classes\\.md\\OpenWithProgids", "Other.md", "");

    await integrate("apply");
    const applied = await read();
    expect(applied["RegisteredApplications"]).toEqual({
      [APP_NAME_IN_WINDOWS]: `${software}\\irudd-text\\Capabilities`,
    });
    const fileTypes = applied["irudd-text\\Capabilities\\FileAssociations"]!;
    expect(Object.keys(fileTypes).sort()).toEqual([".htm", ".html", ".markdown", ".md", ".txt"]);
    for (const [extension, fileType] of Object.entries(fileTypes)) {
      expect(applied[`Classes\\${fileType}\\shell\\open\\command`]).toEqual({ "": command });
      expect(applied[`Classes\\${extension}\\OpenWithProgids`]).toHaveProperty([fileType], "");
      expect(applied[`Classes\\${extension}`] ?? {}).toEqual({});
    }

    await integrate("restore");
    const restored = await read();
    expect(Object.keys(restored).filter((key) => key.includes("irudd-text"))).toEqual([]);
    expect(restored["RegisteredApplications"]).toEqual({});
    expect(restored["Classes\\.md\\OpenWithProgids"]).toEqual({ "Other.md": "" });
  });

  it("updates an older registration and puts it back when the update fails", async () => {
    const { software, command, add, addDefault, integrate, read } = await prepareRegistration();
    const commandKey = "Classes\\irudd-text.html\\shell\\open\\command";
    await addDefault(commandKey, "old");
    await add("RegisteredApplications", APP_NAME_IN_WINDOWS, `${software}\\old`);

    await integrate("apply");
    expect((await read())[commandKey]).toEqual({ "": command });

    await integrate("restore");
    const restored = await read();
    expect(restored[commandKey]).toEqual({ "": "old" });
    expect(restored["RegisteredApplications"]).toEqual({
      [APP_NAME_IN_WINDOWS]: `${software}\\old`,
    });
    expect(Object.keys(restored)).not.toContain("Classes\\irudd-text.text");
    expect(Object.keys(restored)).not.toContain("irudd-text");
  });
});
