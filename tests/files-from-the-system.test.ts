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
import { MAC_INFO } from "../tools/mac-info.ts";
import { macAsksAboutFileTypes } from "../apps/desktop/src/main/mac-default-files.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";
import { packageWindowsLaunchers } from "../tools/package-windows-launcher.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const MAC_ANSWER = "answer.txt";
const IS_MAC = process.platform === "darwin";
const exec = promisify(execFile);

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-from-system-"));
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

interface FilesAtStart {
  readonly filePaths?: readonly string[];
  readonly macAsksFirst?: boolean;
}

async function launch({ filePaths = [], macAsksFirst = false }: FilesAtStart = {}): Promise<{
  readonly app: ElectronApplication;
  readonly folder: string;
  readonly page: Page;
}> {
  const folder = await makeTempDir();
  const app = await launchHiddenDesktopApp({
    profile: `sys${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(folder, "state"),
    ...(IS_MAC
      ? { preparationScript: await writeFinderScript(folder, filePaths, macAsksFirst) }
      : { launchArguments: filePaths }),
  });
  onTestFinished(() => app.close());
  const page = await app.firstWindow();
  await page.waitForSelector(READY_WINDOW_SELECTOR);
  return { app, folder, page };
}

async function writeFinderScript(
  folder: string,
  filePaths: readonly string[],
  macAsksFirst: boolean,
): Promise<string> {
  const script = path.join(folder, "finder.cjs");
  const authorityScript = path.join(folder, "asked-authority.cjs");
  await fs.writeFile(
    authorityScript,
    `const fs = require("node:fs/promises");
const { opendir } = fs;
fs.opendir = async (...args) => {
  for (;;) {
    const answer = await fs.readFile(${JSON.stringify(path.join(folder, MAC_ANSWER))}, "utf8").catch(() => "");
    if (answer === "yes") return opendir(...args);
    if (answer === "no") throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
require("node:module").syncBuiltinESMExports();
const [entry] = process.argv.splice(2, 1);
import(require("node:url").pathToFileURL(entry).href);
`,
  );
  await fs.writeFile(
    script,
    `const { app } = require("electron");
const fs = require("node:fs/promises");
app.on("newListener", (name) => {
  if (name !== "open-file") return;
  process.nextTick(() => {
    for (const filePath of ${JSON.stringify(filePaths)}) {
      app.emit("open-file", { preventDefault() {} }, filePath);
    }
  });
});
if (${macAsksFirst}) {
  const { utilityProcess } = require("electron");
  const fork = utilityProcess.fork.bind(utilityProcess);
  utilityProcess.fork = (entry, args, options) =>
    fork(${JSON.stringify(authorityScript)}, [entry, ...args], options);
}
`,
  );
  return script;
}

async function answerMac(folder: string, answer: "yes" | "no"): Promise<void> {
  const written = path.join(folder, "being-written");
  await fs.writeFile(written, answer);
  await fs.rename(written, path.join(folder, MAC_ANSWER));
}

function openWhileRunning(app: ElectronApplication, filePath: string): Promise<boolean> {
  return app.evaluate(
    ({ app: electronApp }, { isMac, data }) =>
      isMac
        ? electronApp.emit("open-file", { preventDefault: () => undefined }, data.filePaths[0])
        : electronApp.emit("second-instance", {}, [], "", data),
    { isMac: IS_MAC, data: { filePaths: [filePath] } },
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

  it("opens the file it was started with, then one while running", async () => {
    const folder = await makeTempDir();
    const first = path.join(folder, "first file.txt");
    const second = path.join(folder, "zweite ö.txt");
    await fs.writeFile(first, "one\n");
    await fs.writeFile(second, "two\n");

    const { app, page } = await launch({ filePaths: [first] });
    await page.getByRole("region", { name: "first file.txt", exact: true }).waitFor();
    if (process.platform === "win32") {
      expect(await app.evaluate(() => process.cwd())).toBe(os.homedir());
    }

    await openWhileRunning(app, second);
    await page.getByRole("region", { name: "zweite ö.txt", exact: true }).waitFor();
  });

  it("says so when the file is gone, at the start and later", async () => {
    const folder = await makeTempDir();
    const { app, page } = await launch({
      filePaths: [path.join(folder, "gone.md"), path.join(folder, "lost.md")],
    });
    await page
      .getByText("gone.md could not be found. It may have been moved or deleted.")
      .waitFor();
    await page.getByText("lost.md could not be found.").waitFor();

    await openWhileRunning(app, path.join(folder, "also gone.md"));
    await page.getByText("also gone.md could not be found.").waitFor();
  });

  it.runIf(IS_MAC)("shows the last of several files and names every one that is gone", async () => {
    const folder = await makeTempDir();
    const names = ["one.txt", "two.txt", "three.txt"];
    await Promise.all(names.map((name) => fs.writeFile(path.join(folder, name), name)));
    const { app, page } = await launch();
    await app.evaluate(
      ({ app: electronApp }, filePaths) => {
        for (const filePath of filePaths) {
          electronApp.emit("open-file", { preventDefault: () => undefined }, filePath);
        }
      },
      ["gone.md", ...names, "lost.md"].map((name) => path.join(folder, name)),
    );
    await page.getByText("gone.md could not be found.").waitFor();
    await page.getByText("lost.md could not be found.").waitFor();
    await page.getByRole("region", { name: "three.txt", exact: true }).waitFor();
  });

  it.runIf(IS_MAC)("shows the window while macOS asks, and the file after the answer", async () => {
    const file = path.join(await makeTempDir(), "asked about.txt");
    await fs.writeFile(file, "yes\n");
    const { folder, page } = await launch({ filePaths: [file], macAsksFirst: true });
    const sheet = page.getByRole("region", { name: "asked about.txt", exact: true });
    expect(await sheet.count()).toBe(0);
    expect(await page.getByText("took too long").count()).toBe(0);
    await answerMac(folder, "yes");
    await sheet.waitFor();
  });

  it.runIf(IS_MAC)("says where to allow a folder the user kept closed", async () => {
    const file = path.join(await makeTempDir(), "kept out.txt");
    await fs.writeFile(file, "no\n");
    const { folder, page } = await launch({ filePaths: [file], macAsksFirst: true });
    await answerMac(folder, "no");
    await page.getByText("kept out.txt could not be opened").waitFor();
    await page.getByText("Privacy & Security → Files & Folders").waitFor();
  });

  it.runIf(IS_MAC)(
    "passes a file that arrives while quitting to the next start of the bundle",
    async () => {
      const folder = await makeTempDir();
      const record = path.join(folder, "relaunch.json");
      const late = path.join(folder, "late.md");
      const { app } = await launch();
      const closed = app.waitForEvent("close");
      await app.evaluate(
        ({ app: electronApp }, { recordPath, latePath }) => {
          const childProcess = process.getBuiltinModule("node:child_process");
          childProcess.spawn = ((_command: string, args: readonly string[]) => {
            process.getBuiltinModule("node:fs").writeFileSync(recordPath, JSON.stringify(args));
            const { EventEmitter } = process.getBuiltinModule("node:events");
            const child = Object.assign(new EventEmitter(), { unref: () => undefined });
            setImmediate(() => child.emit("spawn"));
            return child;
          }) as unknown as typeof childProcess.spawn;
          process.getBuiltinModule("node:module").syncBuiltinESMExports();
          Object.defineProperty(electronApp, "isPackaged", { value: true });
          process.execPath = "/Apps/irudd-text.app/Contents/MacOS/irudd-text";
          setImmediate(() => {
            electronApp.quit();
            electronApp.emit("open-file", { preventDefault: () => undefined }, latePath);
          });
        },
        { recordPath: record, latePath: late },
      );
      await closed;
      const args = JSON.parse(await fs.readFile(record, "utf8")) as readonly string[];
      expect(args).toContain("/Apps/irudd-text.app");
      expect(args.at(-1)).toBe(late);
    },
  );

  it.runIf(process.platform === "win32")(
    "passes a file that arrives while quitting on to the next start",
    async () => {
      const folder = await makeTempDir();
      const record = path.join(folder, "relaunch.json");
      const late = path.join(folder, "late.md");
      const { app } = await launch();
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
    },
  );

  it("offers itself for its file types without claiming to own them", () => {
    const types = MAC_INFO.CFBundleDocumentTypes;
    expect(types.flatMap((type) => type.LSItemContentTypes).sort()).toEqual([
      "net.daringfireball.markdown",
      "public.html",
      "public.plain-text",
    ]);
    expect(types.map((type) => type.LSHandlerRank)).toEqual(types.map(() => "Alternate"));
  });

  it.runIf(IS_MAC)(
    "lets macOS ask about default files, and says when nothing is left",
    async () => {
      const { app, page } = await launch();
      await app.evaluate(
        ({ ipcMain }, { can, choose }) => {
          ipcMain.removeHandler(can);
          ipcMain.handle(can, () => true);
          ipcMain.removeHandler(choose);
          const outcomes = [
            () => Promise.reject(new Error("no")),
            () => "asked",
            () => "nothingLeft",
          ];
          ipcMain.handle(choose, () => outcomes.shift()!());
        },
        {
          can: SHELL_CALL_CHANNELS.canChooseDefaultFiles,
          choose: SHELL_CALL_CHANNELS.chooseDefaultFiles,
        },
      );
      await page.keyboard.press("ControlOrMeta+,");
      const choose = page.getByRole("button", { name: "Choose file types" });
      const failure = page.getByText("Not every file type was changed.");
      const nothingLeft = page.getByText("irudd-text already opens Markdown, text and HTML files.");
      await choose.click();
      await failure.waitFor();
      await choose.click();
      await failure.waitFor({ state: "detached" });
      expect(await nothingLeft.count()).toBe(0);
      await choose.click();
      await nothingLeft.waitFor();
    },
  );

  it.runIf(process.platform === "win32")(
    "offers the Windows settings for default files only in an app Windows knows",
    async () => {
      const { app, page } = await launch();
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
    },
  );
});

describe("macOS versions that ask before changing a default app", () => {
  it("offers the choice from macOS 27", () => {
    expect(["26.4", "27.0.1", "28"].map(macAsksAboutFileTypes)).toEqual([false, true, true]);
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
