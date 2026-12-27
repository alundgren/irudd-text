import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const STEP_TIMEOUT_MS = 8_000;

let root: string;
let folder: string;
let trash: string;
let app: ElectronApplication;
let page: Page;

function sheet(name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

function row(name: string): Locator {
  return page.locator(".tree-viewport").getByRole("treeitem", { name, exact: true });
}

async function choose(target: Locator, action: string): Promise<void> {
  await target.click({ button: "right" });
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

async function giveName(name: string): Promise<void> {
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.keyboard.press("Enter");
}

async function useFolderAsTrash(): Promise<void> {
  await app.evaluate(({ shell }, trashFolder) => {
    shell.trashItem = async (entryPath) => {
      const { rename } = process.getBuiltinModule("node:fs/promises");
      const { basename, join } = process.getBuiltinModule("node:path");
      await rename(entryPath, join(trashFolder, basename(entryPath)));
    };
  }, trash);
}

async function keepCopiedTextInThePage(): Promise<void> {
  await page.evaluate(() => {
    navigator.clipboard.writeText = (text) => {
      document.documentElement.dataset["copied"] = text;
      return Promise.resolve();
    };
  });
}

function copied(): Promise<string | undefined> {
  return page.evaluate(() => document.documentElement.dataset["copied"]);
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-file-menu-")));
  folder = path.join(root, "work");
  trash = path.join(root, "trash");
  await fs.mkdir(path.join(folder, "src"), { recursive: true });
  await fs.mkdir(trash);
  await fs.writeFile(path.join(folder, "src", "code.ts"), "const a = 1;\n");
  await fs.writeFile(path.join(folder, "notes.txt"), "notes\n");
  app = await launchHiddenDesktopApp({
    profile: `menu${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
    openFolderPath: folder,
  });
  app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
  page = await app.firstWindow();
  await page.waitForSelector(READY_WINDOW_SELECTOR);
  await useFolderAsTrash();
  await keepCopiedTextInThePage();
});

afterEach(async () => {
  await app.close();
  await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
});

describe("the file list's right-click menu", () => {
  it("opens another folder from the folder's own heading", async () => {
    const other = path.join(root, "other");
    await fs.mkdir(other);
    await Promise.all(
      Array.from({ length: 80 }, (_, index) =>
        fs.writeFile(path.join(folder, "src", `part-${index}.ts`), ""),
      ),
    );
    await row("src").click();
    await row("part-0.ts").waitFor();
    await page.locator(".tree-scroller").evaluate((list) => list.scrollTo(0, 600));
    const pinnedRows = page.locator(".tree-sticky .tree-row");
    await pinnedRows.waitFor();
    await app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [chosen] });
    }, other);
    await choose(page.getByRole("heading", { name: "work" }), "Open folder…");
    await page.getByRole("heading", { name: "other" }).waitFor();
    await page.getByRole("tree").getByText("(empty folder)").waitFor();
    expect(await pinnedRows.count()).toBe(0);
  });

  it("makes files and folders where it was opened", async () => {
    await choose(row("src"), "New file…");
    await giveName("fresh.ts");
    await sheet("fresh.ts").waitFor();
    await row("fresh.ts").waitFor();
    expect(await fs.readdir(path.join(folder, "src"))).toEqual(["code.ts", "fresh.ts"]);

    await choose(row("code.ts"), "New folder…");
    await giveName("inside");
    await row("inside").waitFor();
    expect(await row("inside").getAttribute("aria-level")).toBe("2");

    const list = page.locator(".tree-scroller");
    const { height } = (await list.boundingBox())!;
    await list.click({ button: "right", position: { x: 40, y: height - 20 } });
    const items = page.getByRole("menuitem");
    const folderActions = [
      "New file…",
      "New folder…",
      "Open folder…",
      "Open file…",
      "Copy full path",
    ];
    expect(await items.allTextContents()).toEqual(folderActions);
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "detached" });
    await page.getByRole("heading", { name: "work" }).click({ button: "right" });
    await expect.poll(() => items.allTextContents()).toEqual(folderActions);
    await page.getByRole("menuitem", { name: "New file…" }).click();
    await giveName("notes.txt");
    await page.getByRole("alert").getByText("There is already something named").waitFor();
    await giveName("top.txt");
    await sheet("top.txt").waitFor();
    expect(await fs.readdir(folder)).toContain("top.txt");
  });

  it("renames a folder around a file being typed in", async () => {
    await row("src").click();
    await row("code.ts").click();
    await sheet("code.ts").getByRole("textbox").click();
    await page.keyboard.type("typed ");
    await choose(row("src"), "Rename…");
    await giveName("lib");
    await row("lib").waitFor();
    await row("src").waitFor({ state: "detached" });
    await row("code.ts").waitFor();
    await sheet("code.ts").getByText("Unsaved").waitFor();

    await choose(row("code.ts"), "Rename…");
    await giveName("code.md");
    await sheet("code.md").waitFor();
    await sheet("code.ts").waitFor({ state: "detached" });
    await sheet("code.md").getByRole("textbox", { name: "code.md" }).click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("more ");
    await page.keyboard.press("ControlOrMeta+S");
    await sheet("code.md").getByText("Unsaved").waitFor({ state: "detached" });
    const saved = await fs.readFile(path.join(folder, "lib", "code.md"), "utf8");
    expect(saved).toMatch(/^more .*typed /s);
  });

  it("copies paths and moves things to the trash", async () => {
    await row("src").click();
    const file = path.join(folder, "src", "code.ts");
    await choose(row("code.ts"), "Copy relative path");
    await expect.poll(copied).toBe(path.join("src", "code.ts"));
    await choose(row("code.ts"), "Copy full path");
    await expect.poll(copied).toBe(file);

    await row("code.ts").click();
    await sheet("code.ts").waitFor();
    await choose(row("src"), "Delete");
    await row("src").waitFor({ state: "detached" });
    await sheet("code.ts").waitFor({ state: "detached" });
    expect(await fs.readdir(path.join(trash, "src"))).toEqual(["code.ts"]);
  });
});
