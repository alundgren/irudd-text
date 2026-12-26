import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { AuthorityService } from "@irudd-text/authority";
import { changeUntilSeen } from "../simulation/fakes/outside-changes.ts";
import { launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const ROW_HEIGHT = 27;
const MAX_NATIVE_HEIGHT = 8_000_000;
const WAIT_TIMEOUT_MS = 10_000;

let root: string;
let folder: string;
let stateDir: string;
let app: ElectronApplication | undefined;

async function drawFrameInHiddenWindow(): Promise<void> {
  await app?.windows()[0]?.screenshot({ clip: { x: 0, y: 0, width: 1, height: 1 } });
}

async function waitFor(description: string, predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await drawFrameInHiddenWindow();
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`Timed out waiting until ${description}.`);
}

async function createFiles(directory: string, names: readonly string[]): Promise<void> {
  const absolute = path.join(folder, directory);
  await fs.mkdir(absolute, { recursive: true });
  await Promise.all(names.map((name) => fs.writeFile(path.join(absolute, name), "x\n")));
}

const numbered = (count: number, prefix: string, suffix = ".txt"): readonly string[] =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}${suffix}`);

async function openApp(): Promise<Page> {
  app = await launchHiddenDesktopApp({
    profile: `tree${crypto.randomBytes(4).toString("hex")}`,
    stateDir,
    openFolderPath: folder,
  });
  const page = await app.firstWindow();
  await page.waitForSelector(".tree-row[aria-posinset]");
  return page;
}

async function saveExpandedPathsBeforeStart(expandedPaths: readonly string[]): Promise<void> {
  const authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
  const record = await authority.folders.open(folder);
  authority.folders.saveExpandedPaths(record.folderId, expandedPaths);
  await authority.close();
}

async function readSavedPaths(): Promise<readonly string[]> {
  const authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
  const record = await authority.folders.open(folder);
  const saved = authority.folders.getExpandedPaths(record.folderId);
  await authority.close();
  return saved;
}

function labels(page: Page): Promise<string[]> {
  return page.locator(".tree-viewport .tree-label").allTextContents();
}

function row(page: Page, label: string) {
  return page
    .locator(".tree-viewport .tree-row")
    .filter({ has: page.getByText(label, { exact: true }) });
}

function readTree(page: Page) {
  return page.evaluate(() => {
    const host = document.querySelector<HTMLElement>(".tree-scroller")!;
    const hostTop = host.getBoundingClientRect().top;
    const place = (element: Element) => ({
      label: element.querySelector(".tree-label")?.textContent ?? element.textContent ?? "",
      top: element.getBoundingClientRect().top - hostTop,
    });
    const active = document.activeElement?.closest<HTMLElement>(".tree-row");
    return {
      height: host.clientHeight,
      nativeTop: host.scrollTop,
      nativeHeight: host.scrollHeight,
      sticky: [...host.querySelectorAll(".tree-sticky .tree-row")].map(place),
      rows: [...host.querySelectorAll(".tree-viewport .tree-row:not(.is-parked)")].map(place),
      focused: active
        ? {
            ...place(active),
            level: active.getAttribute("aria-level"),
            position: active.getAttribute("aria-posinset"),
            setSize: active.getAttribute("aria-setsize"),
            tabIndex: active.tabIndex,
            parked: active.classList.contains("is-parked"),
          }
        : undefined,
      tabStops: host.querySelectorAll('[tabindex="0"]').length,
    };
  });
}

async function expectFocusedRowIsUncovered(page: Page, label: string): Promise<void> {
  await waitFor(`"${label}" is focused and visible`, async () => {
    const { focused, sticky, height } = await readTree(page);
    const coveredHeight = Math.max(0, ...sticky.map(({ top }) => top + ROW_HEIGHT));
    return (
      focused?.label === label &&
      !focused.parked &&
      focused.top >= coveredHeight - 1 &&
      focused.top + ROW_HEIGHT <= height + 1
    );
  });
}

async function scrollTreeTo(page: Page, scrollTop: number): Promise<void> {
  await page.evaluate((top) => {
    document.querySelector(".tree-scroller")!.scrollTop = top;
  }, scrollTop);
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-tree-e2e-")));
  folder = path.join(root, "workspace");
  stateDir = path.join(root, "state");
  await fs.mkdir(folder);
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
});

describe("file tree in the running app", () => {
  it("joins single folders, supports per-segment collapse, keeps extensions and spaces readable when narrow, and remembers what was open", async () => {
    const longName = "file-tree-virtual-scroll-improvements.test.tsx";
    const spacedName = "Meeting notes 12.docx";
    await createFiles("src/main/java", ["App.java", "Util.java"]);
    await fs.mkdir(path.join(folder, "empty-dir"), { recursive: true });
    await createFiles("", [
      longName,
      spacedName,
      ".env.production",
      "דוח-שנתי-ארוך-מאוד-עם-שם-ארוך.pdf",
    ]);
    let page = await openApp();
    await row(page, "src").click();
    await waitFor("the joined folder is open", async () =>
      (await labels(page)).includes("Util.java"),
    );
    expect((await labels(page)).slice(0, 4)).toEqual([
      "empty-dir",
      "src/main/java",
      "App.java",
      "Util.java",
    ]);

    await page.locator(".tree-viewport .tree-segment", { hasText: "main" }).first().click();
    await waitFor("clicking main segment collapses main while keeping src open", async () =>
      (await labels(page)).includes("src/main"),
    );
    await row(page, "src/main").click();
    await waitFor("clicking collapsed joined row re-opens the full chain in one click", async () =>
      (await labels(page)).includes("Util.java"),
    );

    await row(page, "empty-dir").click();
    await waitFor("empty folder notice appears", async () =>
      (await page.locator(".tree-viewport .tree-row-muted").allTextContents()).includes(
        "(empty folder)",
      ),
    );
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expectFocusedRowIsUncovered(page, "src/main/java");

    const shown = await page.evaluate(
      ({ name, spaced }) => {
        document.querySelector<HTMLElement>(".files-panel")!.style.width = "160px";
        const label = [...document.querySelectorAll(".tree-label")].find(
          (candidate) => candidate.textContent === name,
        )!;
        const start = label.querySelector<HTMLElement>(".tree-label-start")!;
        const end = label.querySelector<HTMLElement>(".tree-label-end")!;
        const endText = label.querySelector(".tree-label-end-text")!.firstChild!;
        const characterLeft = (offset: number): number => {
          const range = document.createRange();
          range.setStart(endText, offset);
          range.setEnd(endText, offset + 1);
          return range.getBoundingClientRect().left;
        };

        const spacedLabel = [...document.querySelectorAll(".tree-label")].find(
          (candidate) => candidate.textContent === spaced,
        )!;
        const spacedStart = spacedLabel.querySelector<HTMLElement>(".tree-label-start")!;
        const spacedEndText = spacedLabel.querySelector(".tree-label-end-text")!.firstChild!;
        const spaceRange = document.createRange();
        spaceRange.setStart(spacedEndText, 0);
        spaceRange.setEnd(spacedEndText, 1);

        return {
          startIsCut: start.scrollWidth > start.clientWidth && start.clientWidth > 0,
          endIsWhole: end.scrollWidth <= end.clientWidth,
          endIsInside:
            end.getBoundingClientRect().right <= label.getBoundingClientRect().right + 0.5,
          dotComesFirst: characterLeft(0) < characterLeft(1),
          spacedText: spacedLabel.textContent,
          spaceWidth: spaceRange.getBoundingClientRect().width,
          spacedStartHasText: spacedStart.textContent === "Meeting notes",
        };
      },
      { name: longName, spaced: spacedName },
    );
    expect(shown.startIsCut).toBe(true);
    expect(shown.endIsWhole).toBe(true);
    expect(shown.endIsInside).toBe(true);
    expect(shown.dotComesFirst).toBe(true);
    expect(shown.spacedText).toBe(spacedName);
    expect(shown.spaceWidth).toBeGreaterThan(1);
    expect(shown.spacedStartHasText).toBe(true);

    await waitFor("the open folders are saved", async () => {
      const saved = await readSavedPaths();
      return [...saved].sort().join() === "empty-dir,src,src/main,src/main/java";
    });
    await app!.close();
    page = await openApp();
    await waitFor("the open folders are back", async () =>
      (await labels(page)).includes("Util.java"),
    );
  });

  it("pins folder headers, collapses them in place, and keeps keyboard focus while scrolling", async () => {
    await createFiles("outer/inner", numbered(60, "deep"));
    await createFiles("outer", numbered(40, "mid"));
    await createFiles("", numbered(80, "top"));
    await saveExpandedPathsBeforeStart(["outer", "outer/inner"]);
    const page = await openApp();
    await waitFor("both folders are open", async () => (await labels(page)).includes("deep5.txt"));

    await row(page, "deep5.txt").focus();
    await scrollTreeTo(page, 30 * ROW_HEIGHT + 7);
    await waitFor("both folders are pinned", async () => {
      const { sticky } = await readTree(page);
      return (
        sticky.map(({ label, top }) => `${label}@${Math.round(top)}`).join() === "outer@0,inner@27"
      );
    });
    const parked = await readTree(page);
    expect(parked.focused).toMatchObject({
      label: "deep5.txt",
      level: "3",
      position: "6",
      setSize: "60",
      tabIndex: 0,
      parked: true,
    });
    expect(parked.tabStops).toBe(1);

    await page.keyboard.press("ArrowUp");
    await expectFocusedRowIsUncovered(page, "deep4.txt");
    await page.keyboard.press("End");
    await expectFocusedRowIsUncovered(page, "top79.txt");
    await page.keyboard.press("Home");
    await expectFocusedRowIsUncovered(page, "outer");

    await scrollTreeTo(page, 30 * ROW_HEIGHT + 7);
    await waitFor("both folders are pinned again", async () => {
      const { sticky } = await readTree(page);
      return sticky.length === 2;
    });
    await page.locator(".tree-sticky .tree-row", { hasText: "inner" }).click();
    await waitFor("the inner folder is closed", async () =>
      (await labels(page)).includes("mid0.txt"),
    );
    const collapsed = await readTree(page);
    expect(collapsed.rows.find(({ label }) => label === "outer")?.top).toBeCloseTo(0, 0);
    expect(collapsed.rows.find(({ label }) => label === "inner")?.top).toBeCloseTo(ROW_HEIGHT, 0);
    expect(collapsed.focused?.label).toBe("inner");

    await page.keyboard.press("ArrowLeft");
    await expectFocusedRowIsUncovered(page, "outer");
  });

  it("keeps the visible rows still when files appear above them", async () => {
    await createFiles("a", numbered(30, "a"));
    await createFiles("", numbered(80, "top"));
    await saveExpandedPathsBeforeStart(["a"]);
    const page = await openApp();
    await waitFor("the folder is open", async () => (await labels(page)).includes("a3.txt"));
    await scrollTreeTo(page, 60 * ROW_HEIGHT + 5);
    const topOf = async (label: string): Promise<number | undefined> =>
      (await readTree(page)).rows.find((shown) => shown.label === label)?.top;
    await waitFor("the lower rows are shown", async () => (await topOf("top35.txt")) !== undefined);
    const topBefore = (await topOf("top35.txt"))!;
    const { nativeTop } = await readTree(page);

    await createFiles("a", ["0-new.txt", "1-new.txt"]);
    await waitFor("the new files are counted", async () => {
      return (await readTree(page)).nativeTop > nativeTop;
    });
    expect(await topOf("top35.txt")).toBeCloseTo(topBefore, 0);
  });

  it("loads further pages of a large folder as they are reached", async () => {
    await createFiles("", numbered(5_200, "f"));
    const page = await openApp();
    await page.locator(".tree-viewport .tree-row").first().focus();
    await page.keyboard.press("End");
    await waitFor("the last page is loaded", async () => {
      return (await readTree(page)).nativeHeight === 5_200 * ROW_HEIGHT;
    });
    await page.keyboard.press("End");
    await expectFocusedRowIsUncovered(page, "f5199.txt");
    expect((await readTree(page)).focused).toMatchObject({ position: "5200", setSize: "5200" });
  });

  it("scrolls through more rows than the browser can lay out", async () => {
    const linkCount = 70;
    const filesPerLink = 5_000;
    await createFiles("data", numbered(filesPerLink, "f"));
    const links = Array.from({ length: linkCount }, (_, index) => `link${index}`);
    await fs.mkdir(path.join(folder, "links"));
    for (const link of links) {
      const linkPath = path.join(folder, "links", link);
      await fs.symlink(path.join(folder, "data"), linkPath, "junction");
    }
    await createFiles("", ["last.txt"]);
    await saveExpandedPathsBeforeStart(["links", ...links.map((link) => `links/${link}`)]);
    const page = await openApp();
    const contentHeight = (3 + linkCount * (filesPerLink + 1)) * ROW_HEIGHT;
    expect(contentHeight).toBeGreaterThan(MAX_NATIVE_HEIGHT);
    await waitFor("the height cap is reached", async () => {
      return (await readTree(page)).nativeHeight === MAX_NATIVE_HEIGHT;
    });

    await page.locator(".tree-viewport .tree-row").first().focus();
    await waitFor("every link is loaded", async () => {
      await page.keyboard.press("End");
      return (await labels(page)).slice(-3).join() === "f4998.txt,f4999.txt,last.txt";
    });
    await expectFocusedRowIsUncovered(page, "last.txt");
    await page.keyboard.press("ArrowUp");
    await expectFocusedRowIsUncovered(page, "f4999.txt");
    await page.keyboard.press("ArrowLeft");
    await expectFocusedRowIsUncovered(page, "link69");

    await scrollTreeTo(page, MAX_NATIVE_HEIGHT / 2 - 10_000);
    await waitFor("the middle is shown", async () => {
      const { sticky } = await readTree(page);
      return sticky.map(({ label }) => label).join() === "links,link34";
    });
    const before = await readTree(page);
    const reference = before.rows[20]!;
    await page.locator(".tree-scroller").hover();
    await page.mouse.wheel(0, 120);
    await waitFor("the wheel scrolled and the scrollbar settled", async () => {
      const { nativeTop, rows } = await readTree(page);
      const moved = rows.find(({ label }) => label === reference.label);
      const isWhereItBelongs =
        moved !== undefined && Math.abs(moved.top - (reference.top - 120)) < 0.5;
      const isScrollbarSettled = nativeTop > before.nativeTop && nativeTop < before.nativeTop + 119;
      return isWhereItBelongs && isScrollbarSettled;
    });
  });

  it("shows ignored files and folders that appear, and opens the folders above a file", async () => {
    await createFiles("", [".gitignore", "ignored.log"]);
    await fs.writeFile(path.join(folder, ".gitignore"), "*.log\nbuild\n");
    await createFiles("deep/er", ["found.txt", "other.txt"]);
    const page = await openApp();
    await waitFor("ignored files are listed", async () =>
      (await labels(page)).includes("ignored.log"),
    );
    let newFolders = 0;
    await changeUntilSeen(
      () => fs.mkdir(path.join(folder, `new${newFolders++}`)),
      async () => (await labels(page)).includes("new0"),
    );
    await fs.mkdir(path.join(folder, "build"));
    await waitFor("the ignored folder appears", async () => (await labels(page)).includes("build"));

    await page.keyboard.press(process.platform === "darwin" ? "Meta+p" : "Control+p");
    await page.getByRole("combobox", { name: "File name" }).fill("found");
    const found = page.getByRole("option", { name: "found.txt" });
    await found.and(page.locator("[data-highlighted]")).waitFor();
    await page.keyboard.press("Enter");
    await waitFor("the opened file is marked in the tree", async () =>
      (await page.locator(".tree-row.is-active").allTextContents()).includes("found.txt"),
    );

    await page.getByRole("treeitem", { name: "other.txt" }).dblclick();
    await waitFor("the other file is active", async () =>
      (await page.locator(".tree-row.is-active").allTextContents()).includes("other.txt"),
    );
    await fs.rm(path.join(folder, "ignored.log"));
    await waitFor(
      "the deleted file is gone",
      async () => !(await labels(page)).includes("ignored.log"),
    );
  });
});
