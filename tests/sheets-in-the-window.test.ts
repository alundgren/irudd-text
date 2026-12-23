import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import { it } from "vite-plus/test";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const STEP_TIMEOUT_MS = 8_000;
const MOST_REQUESTS_PER_FRAME = 4;
const SHEETS_THAT_NEED_ROOM = 5;

async function withFolderOpen(
  work: (page: Page, app: ElectronApplication) => Promise<void>,
): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-sheets-"));
  const folder = path.join(root, "folder");
  await fs.mkdir(folder);
  for (const name of ["looking.txt", "other.txt", "third.txt"]) {
    await fs.writeFile(path.join(folder, name), "one\ntwo\nthree\n");
  }
  const app = await launchHiddenDesktopApp({
    profile: `sheets${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
    openFolderPath: folder,
  });
  try {
    app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
    const page = await app.firstWindow();
    await page.waitForSelector(READY_WINDOW_SELECTOR);
    await page.getByRole("treeitem", { name: "looking.txt" }).click();
    await work(page, app);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

function appRegionOf(element: Element): string {
  return getComputedStyle(element).getPropertyValue("app-region");
}

async function widthOf(sheet: Locator): Promise<number> {
  return sheet.evaluate((element: HTMLElement) => element.offsetWidth);
}

async function grabRightEdge(page: Page, sheet: Locator): Promise<{ x: number; y: number }> {
  const edge = sheet.locator("[data-sheet-edge]");
  await edge.hover();
  const box = (await edge.boundingBox())!;
  const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  return at;
}

async function namesFromTheLeft(page: Page): Promise<string> {
  const sheets = await page.locator("[data-sheet]").evaluateAll((elements) =>
    elements.map((element) => ({
      name: element.getAttribute("aria-label") ?? "",
      left: element.getBoundingClientRect().left,
    })),
  );
  return sheets
    .toSorted((one, other) => one.left - other.left)
    .map(({ name }) => name.replace(".txt", ""))
    .join(" ");
}

async function dragFromList(page: Page, name: string): Promise<void> {
  const row = (await page.getByRole("treeitem", { name }).boundingBox())!;
  const at = { x: row.x + row.width / 2, y: row.y + row.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 20, at.y, { steps: 3 });
}

async function moveOver(page: Page, name: string, part: number): Promise<void> {
  const sheet = page.getByRole("region", { name });
  const stillFor = 300;
  await page.waitForTimeout(stillFor);
  const box = (await sheet.boundingBox())!;
  await page.mouse.move(box.x + box.width * part, box.y + 70, { steps: 5 });
}

function middleOf(page: Page): Locator {
  return page.getByRole("separator", { name: /^Between/ });
}

function overview(page: Page, pressed: boolean): Locator {
  return page.getByRole("button", { name: "Overview", pressed });
}

function animationRequestsPerFrame(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const request = window.requestAnimationFrame.bind(window);
    let requests = 0;
    window.requestAnimationFrame = (callback) => {
      requests++;
      return request(callback);
    };
    const frames = 20;
    for (let frame = 0; frame < frames; frame++) {
      await new Promise(request);
    }
    window.requestAnimationFrame = request;
    return requests / frames;
  });
}

it.concurrent("adds a new file beside the one you were looking at, and marks the row you are on", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const looking = page.getByRole("region", { name: "looking.txt" });
    await looking.locator(".irudd-editor-line-text").nth(1).click();
    expect(await looking.locator(".irudd-editor-row[data-current-line]").allTextContents()).toEqual(
      ["2two"],
    );

    await page.getByRole("button", { name: "New file" }).click();
    const added = page.getByRole("region", { name: "New file" });
    await added.locator(":focus").waitFor({ state: "attached" });
    await page.keyboard.type("words");
    await added.getByText("Unsaved").waitFor();

    expect(await looking.count()).toBe(1);
    expect(await added.getByText(/saved/i).allTextContents()).toEqual(["Unsaved"]);
  });
});

it.concurrent("widens a sheet by its edge, past the window too, in one drawing loop", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const sheet = page.getByRole("region", { name: "looking.txt" });
    const before = await widthOf(sheet);
    const edge = await grabRightEdge(page, sheet);
    await page.mouse.move(edge.x + 100, edge.y, { steps: 5 });
    await expect
      .poll(async () => Math.abs((await widthOf(sheet)) - before - 100))
      .toBeLessThanOrEqual(1);

    const windowWidth = await page.evaluate(() => window.innerWidth);
    await page.mouse.move(windowWidth - 2, edge.y);
    await expect.poll(() => widthOf(sheet), { timeout: 5_000 }).toBeGreaterThan(windowWidth);
    expect(await animationRequestsPerFrame(page)).toBeLessThan(MOST_REQUESTS_PER_FRAME);
    await page.mouse.up();

    expect(await sheet.getByRole("button", { name: "Keep", exact: true }).count()).toBe(0);
  });
});

it.concurrent("leaves as little room beside a full sheet as above it, and holds still when you pull its edge in", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const sheet = page.getByRole("region", { name: "looking.txt" });
    const spaceAround = async (): Promise<{ above: number; left: number; right: number }> => {
      const desk = (await page.locator("[data-strip]").boundingBox())!;
      const box = (await sheet.boundingBox())!;
      return {
        above: Math.round(box.y - desk.y),
        left: Math.round(box.x - desk.x),
        right: Math.round(desk.x + desk.width - box.x - box.width),
      };
    };
    const room = (await page.locator("[data-strip]").boundingBox())!.width;
    const edge = await grabRightEdge(page, sheet);
    const { above } = await spaceAround();
    const toFill = room - 2 * above - (await widthOf(sheet));
    await page.mouse.move(edge.x + toFill, edge.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(spaceAround).toEqual({ above, left: above, right: above });

    const pulledIn = 20;
    const again = await grabRightEdge(page, sheet);
    await page.mouse.move(again.x - pulledIn, again.y, { steps: 5 });
    const longEnoughToSlide = 300;
    await page.waitForTimeout(longEnoughToSlide);
    expect(await spaceAround()).toEqual({ above, left: above, right: above + pulledIn });
    await page.mouse.up();
  });
});

it.concurrent("opens a file at its start, draws it as a picture in the overview, and lets you type again close up", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const sheet = page.getByRole("region", { name: "looking.txt" });
    const rows = sheet.locator(".irudd-editor-row:visible");
    const picture = sheet.locator("canvas");
    await rows.first().waitFor();
    expect(
      await sheet
        .locator(".text-host")
        .evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop]),
    ).toEqual([0, 0]);

    const sheets = page.getByRole("region", { name: /looking\.txt|New file/ });
    for (let count = 1; count < SHEETS_THAT_NEED_ROOM; count++) {
      await expect.poll(() => sheets.count()).toBe(count);
      await page.getByRole("button", { name: "New file", exact: true }).click();
    }
    await expect.poll(() => sheets.count()).toBe(SHEETS_THAT_NEED_ROOM);
    await page.getByRole("button", { name: "Overview" }).click();
    await picture.waitFor();
    expect(await rows.count()).toBe(0);

    await sheet.click();
    await picture.waitFor({ state: "hidden" });
    await sheet.locator(":focus").waitFor({ state: "attached" });
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("zero ");
    await expect.poll(() => rows.first().textContent()).toBe("1zero one");
  });
});

it.concurrent("lets two files share the window, and trade room by the middle", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await dragFromList(page, "other.txt");
    await overview(page, true).waitFor();
    await moveOver(page, "looking.txt", 0.25);
    await page.mouse.up();
    await overview(page, false).waitFor();
    await middleOf(page).waitFor();
    await expect.poll(() => namesFromTheLeft(page)).toBe("other looking");

    const other = page.getByRole("region", { name: "other.txt" });
    const looking = page.getByRole("region", { name: "looking.txt" });
    await expect.poll(async () => (await widthOf(other)) - (await widthOf(looking))).toBe(0);
    const half = await widthOf(other);

    await middleOf(page).hover();
    const middle = (await middleOf(page).boundingBox())!;
    const y = middle.y + middle.height / 2;
    await page.mouse.down();
    await page.mouse.move(middle.x + middle.width / 2 + 60, y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => widthOf(other)).toBeGreaterThan(half + 50);
    expect((await widthOf(other)) + (await widthOf(looking))).toBe(2 * half);
  });
});

it.concurrent("lets you go on writing in a new file once it has a name, where it stood", async ({
  expect,
}) => {
  await withFolderOpen(async (page, app) => {
    const nameChosen = path.join(os.tmpdir(), `named-${crypto.randomBytes(4).toString("hex")}.txt`);
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
    }, nameChosen);
    await page.getByRole("button", { name: "New file", exact: true }).click();
    const added = page.getByRole("region", { name: "New file" });
    await added.locator(":focus").waitFor({ state: "attached" });
    await dragFromList(page, "other.txt");
    await moveOver(page, "New file", 0.75);
    await page.mouse.up();
    await page.getByRole("separator", { name: "Between New file and other.txt" }).waitFor();

    await added.locator(".irudd-editor-row").first().click();
    await page.keyboard.type("words");
    await page.keyboard.press("ControlOrMeta+s");
    const name = path.basename(nameChosen);
    await page.getByRole("separator", { name: `Between ${name} and other.txt` }).waitFor();
    const named = page.getByRole("region", { name });
    await named.locator(":focus").waitFor({ state: "attached" });
    await expect.poll(() => fs.readFile(nameChosen, "utf8").catch(() => "")).toBe("words");
    await page.waitForTimeout(200);
    await page.keyboard.type(" more");
    await expect
      .poll(() => named.locator(".irudd-editor-line-text").first().textContent())
      .toBe("words more");
    await fs.rm(nameChosen);
  });
});

it.concurrent("puts a file back on Escape, takes it off over the file list, and undoes both in the overview", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    for (const name of ["looking.txt", "other.txt", "third.txt"]) {
      await page.getByRole("treeitem", { name }).click();
      const sheet = page.getByRole("region", { name });
      await sheet.getByRole("button", { name: "Keep", exact: true }).click();
    }
    await overview(page, false).click();
    await overview(page, true).waitFor();

    await moveOver(page, "third.txt", 0.5);
    await page.mouse.down();
    await moveOver(page, "looking.txt", 0.25);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect.poll(() => namesFromTheLeft(page)).toBe("looking other third");
    await overview(page, true).waitFor();

    await moveOver(page, "third.txt", 0.5);
    await page.mouse.down();
    await moveOver(page, "looking.txt", 0.25);
    await page.mouse.up();
    await expect.poll(() => namesFromTheLeft(page)).toBe("third looking other");

    await moveOver(page, "other.txt", 0.5);
    await page.mouse.down();
    await page.mouse.move(60, 300, { steps: 6 });
    await page.getByText("Drop here to take it off the strip").waitFor();
    await page.mouse.up();
    await expect.poll(() => namesFromTheLeft(page)).toBe("third looking");

    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => namesFromTheLeft(page)).toBe("third looking other");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => namesFromTheLeft(page)).toBe("looking other third");
  });
});

it.concurrent("lets the mouse reach the folder menu, which hangs from the window's drag area", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await page.getByTitle(/folder$/).click();
    const item = page.getByRole("menuitem", { name: "Open folder" });
    await item.waitFor();

    expect(await item.evaluate(appRegionOf)).toBe("no-drag");
    expect(await page.getByRole("banner").evaluate(appRegionOf)).toBe("drag");
  });
});
