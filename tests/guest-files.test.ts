import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { AuthorityService } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import type { DesktopBridge } from "../apps/desktop/src/ipc.contract.ts";
import {
  filePathOf,
  isGuest,
  pathFromHome,
} from "../apps/desktop/src/renderer/shared/file-names.ts";
import { folderAround } from "../packages/authority/src/fs/folder-around.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";
import { whenStill } from "../tools/window-signals.ts";

const STEP_TIMEOUT_MS = 8_000;

async function makeTempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-guest-")));
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function write(root: string, ...names: readonly string[]): Promise<void> {
  for (const name of names) {
    const filePath = path.join(root, name);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, `${name}\n`);
  }
}

function sheetIn(page: Page, name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

function foldOn(sheet: Locator): Locator {
  return sheet.getByRole("img", { name: "From another folder" });
}

async function launch(root: string, folder: string, file?: string): Promise<Page> {
  const app: ElectronApplication = await launchHiddenDesktopApp({
    profile: `guest${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
    openFolderPath: path.join(root, folder),
    openFilePath: file === undefined ? undefined : path.join(root, file),
  });
  onTestFinished(() => app.close());
  app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
  const page = await app.firstWindow();
  await page.waitForSelector(READY_WINDOW_SELECTOR);
  return page;
}

async function openFromMenu(page: Page, fold: Locator, folder: string): Promise<void> {
  await whenStill(page);
  await fold.click({ button: "right" });
  await page.getByRole("menuitem", { name: `Open ${folder}`, exact: true }).click();
  await page.getByRole("heading", { name: folder, exact: true }).waitFor();
}

describe("a file from outside the open folder", () => {
  it("has a folded corner and its full path on hover, and files in the folder do not", async () => {
    const root = await makeTempDir();
    await write(root, "home/inside.txt", "project/.git/HEAD", "project/notes/guest.txt");
    const page = await launch(root, "home", "project/notes/guest.txt");

    const guest = sheetIn(page, "guest.txt");
    await foldOn(guest).waitFor();
    expect(await guest.locator("h2").getAttribute("title")).toMatch(
      /[/\\]project[/\\]notes[/\\]guest\.txt$/,
    );

    await page.getByRole("treeitem", { name: "inside.txt" }).click();
    const inside = sheetIn(page, "inside.txt");
    await inside.waitFor();
    expect(await foldOn(inside).count()).toBe(0);
    await inside.locator("h2").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close", exact: true }).waitFor();
    expect(await page.getByRole("menuitem", { name: /^Open/ }).count()).toBe(0);
  });

  it("comes along the first time its folder is opened, and then the folder is as it was left", async () => {
    const root = await makeTempDir();
    await write(root, "home/list.txt", "project/.git/HEAD", "project/a/guest.md", "project/b.txt");
    const page = await launch(root, "home", "project/a/guest.md");
    const guest = sheetIn(page, "guest.md");
    await guest.getByRole("radio", { name: "Text" }).click();
    await guest.and(page.locator("[data-view=text]")).waitFor();

    await openFromMenu(page, foldOn(guest), "project");
    await guest.and(page.locator("[data-shown]")).waitFor();
    await foldOn(guest).waitFor({ state: "detached" });
    await guest.and(page.locator("[data-view=text]")).waitFor();
    await page.getByRole("treeitem", { name: "b.txt" }).click();
    await sheetIn(page, "b.txt").and(page.locator("[data-shown]")).waitFor();

    await page.evaluate(
      (home) =>
        (globalThis as unknown as { iruddDesktop: DesktopBridge }).iruddDesktop.openFolder({
          path: home,
        }),
      path.join(root, "home"),
    );
    const again = guest.and(page.locator("[data-shown]"));
    await foldOn(again).waitFor();
    await openFromMenu(page, foldOn(again), "project");
    await sheetIn(page, "b.txt").and(page.locator("[data-shown]")).waitFor();
    expect(await page.locator("[data-sheet]").count()).toBe(1);
  });
});

describe("opening a folder that is gone", () => {
  it("says so in words", async () => {
    const root = await makeTempDir();
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      await expect(authority.folders.open(path.join(root, "project"))).rejects.toThrow(
        "project could not be found. It may have been moved or deleted.",
      );
    } finally {
      await authority.close();
    }
  });
});

describe("the folder a file belongs to", () => {
  it("is the nearest repository, or else the file's own folder", async () => {
    const root = await makeTempDir();
    await write(root, "repo/.git/HEAD", "repo/docs/deep/a.md", "worktree/.git", "loose/sub/b.md");
    expect(await folderAround(path.join(root, "repo/docs/deep/a.md"))).toBe(
      path.join(root, "repo"),
    );
    expect(await folderAround(path.join(root, "worktree/c.md"))).toBe(path.join(root, "worktree"));
    expect(await folderAround(path.join(root, "loose/sub/b.md"))).toBe(
      path.join(root, "loose", "sub"),
    );
  });

  it("is never the whole home folder because of a repository there", async () => {
    const home = await makeTempDir();
    await write(home, ".git/HEAD", "Downloads/a.md");
    expect(await folderAround(path.join(home, "Downloads/a.md"), home)).toBe(
      path.join(home, "Downloads"),
    );
  });
});

describe("the names of guests", () => {
  it.each<[DocumentUri, string]>([
    ["file:///Users/me/a%20b.md", "/Users/me/a b.md"],
    ["file:///C:/Users/me/a.md", "C:\\Users\\me\\a.md"],
    ["file:///C%3A/Users/me/a.md", "C:\\Users\\me\\a.md"],
    ["file://server/share/a.md", "\\\\server\\share\\a.md"],
  ])("writes %s as the system does", (uri, expected) => {
    expect(filePathOf(uri)).toBe(expected);
  });

  it("shortens the home folder", () => {
    expect(pathFromHome(filePathOf("file:///C:/Users/me/a.md"), "C:\\Users\\me")).toBe("~\\a.md");
  });

  it("needs an open folder and a saved file", () => {
    expect(isGuest("file:///b/x.md", "file:///a")).toBe(true);
    expect(isGuest("file:///ab/x.md", "file:///a")).toBe(true);
    expect(isGuest("file:///a/x.md", "file:///a")).toBe(false);
    expect(isGuest("file:///b/x.md", undefined)).toBe(false);
    expect(isGuest("untitled:1", "file:///a")).toBe(false);
  });
});
