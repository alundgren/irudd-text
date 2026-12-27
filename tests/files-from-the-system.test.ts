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
import { filePathsIn, launchDataFrom } from "../apps/desktop/src/main/launched-files.ts";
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
  it("offers the app for its files, keeps other apps' entries, and can be taken back", async () => {
    const root = path.join(await makeTempDir(), "with space");
    const backup = path.join(root, "backup");
    const programs = path.join(root, "programs");
    await fs.mkdir(backup, { recursive: true });
    await packageWindowsLaunchers(
      path.join(REPO_ROOT, "tools/windows-launcher.cs"),
      root,
      path.join(REPO_ROOT, "apps/desktop/icons/icon.ico"),
    );
    const software = `Software\\irudd-text-test-${crypto.randomBytes(4).toString("hex")}`;
    const registryKey = (key: string): string => `HKCU\\${software}\\${key}`;
    onTestFinished(async () => {
      await exec("reg.exe", ["delete", `HKCU\\${software}`, "/f"]).catch(() => undefined);
    });
    const valueAt = async (key: string, name: string): Promise<string | undefined> => {
      const where = name === "" ? ["/ve"] : ["/v", name];
      const found = await exec("reg.exe", ["query", registryKey(key), ...where]).catch(
        () => undefined,
      );
      const text = found && /REG_SZ ?(.*)/.exec(found.stdout)?.[1]?.trim();
      return text === "(value not set)" ? undefined : text;
    };
    const integrate = (action: "apply" | "restore"): Promise<unknown> =>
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
        programs,
        "-SoftwareKey",
        software,
      ]);
    const otherApp = ["Classes\\.md\\OpenWithProgids", "Other.md"] as const;
    const oldCommand = ["Classes\\irudd-text.html\\shell\\open\\command", ""] as const;
    await exec("reg.exe", ["add", registryKey(otherApp[0]), "/v", otherApp[1], "/d", "", "/f"]);

    await integrate("apply");
    const appName = new URL(WINDOWS_DEFAULT_FILES_URL).searchParams.get("registeredAppUser")!;
    const capabilities = await valueAt("RegisteredApplications", appName);
    expect(capabilities).toBe(`${software}\\irudd-text\\Capabilities`);
    for (const extension of [".md", ".markdown", ".txt", ".html", ".htm"]) {
      const fileType = await valueAt("irudd-text\\Capabilities\\FileAssociations", extension);
      expect(await valueAt(`Classes\\${fileType}\\shell\\open\\command`, "")).toBe(
        `"${path.join(root, "irudd-text.exe")}" "%1"`,
      );
      expect(await valueAt(`Classes\\${extension}\\OpenWithProgids`, fileType!)).toBe("");
      expect(await valueAt(`Classes\\${extension}`, "")).toBeUndefined();
    }

    await exec("reg.exe", ["add", registryKey(oldCommand[0]), "/ve", "/d", "old", "/f"]);
    await integrate("apply");
    expect(await valueAt(...oldCommand)).toContain("irudd-text.exe");
    await exec("reg.exe", ["delete", registryKey("Classes\\irudd-text.text"), "/f"]);
    await integrate("apply");
    await integrate("restore");
    await expect(
      exec("reg.exe", ["query", registryKey("Classes\\irudd-text.text")]),
    ).rejects.toThrow();
    await exec("reg.exe", ["add", registryKey(oldCommand[0]), "/ve", "/d", "old", "/f"]);
    await integrate("apply");
    await integrate("restore");
    expect(await valueAt(...oldCommand)).toBe("old");
    expect(await valueAt("RegisteredApplications", appName)).toBe(capabilities);

    await exec("reg.exe", ["delete", registryKey("RegisteredApplications"), "/f"]);
    await exec("reg.exe", ["delete", registryKey("irudd-text"), "/f"]);
    await exec("reg.exe", ["delete", registryKey("Classes"), "/f"]);
    await exec("reg.exe", ["add", registryKey(otherApp[0]), "/v", otherApp[1], "/d", "", "/f"]);
    await integrate("apply");
    await integrate("restore");
    expect(await valueAt("RegisteredApplications", appName)).toBeUndefined();
    expect(await valueAt(...oldCommand)).toBeUndefined();
    expect(await valueAt("Classes\\.md\\OpenWithProgids", "irudd-text.markdown")).toBeUndefined();
    expect(await valueAt(...otherApp)).toBe("");
    await expect(exec("reg.exe", ["query", registryKey("irudd-text")])).rejects.toThrow();
  });
});
