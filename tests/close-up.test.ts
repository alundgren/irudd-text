import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import { it } from "vite-plus/test";
import { resolveLocalIpcEndpoint } from "@irudd-text/authority";
import { connectAgentInT3Code } from "../simulation/fakes/agent-in-t3-code.ts";
import type { InMemoryMcpClient } from "../simulation/fakes/in-memory-mcp-client.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";
import { moveMouse, turnWheel, whenStill } from "../tools/window-signals.ts";

const STEP_TIMEOUT_MS = 8_000;
const CLOSE_TO = 3;
const PRIMARY = process.platform === "darwin" ? ("meta" as const) : ("control" as const);

const LINES = Array.from({ length: 60 }, (_, line) => `Line ${line + 1} of the page.\n`).join("\n");
const PICTURE = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="teal"/></svg>`;
const DIAGRAM = `<!doctype html><style>
body { margin: 0; font: 16px sans-serif }
.row { display: flex; flex-wrap: wrap; gap: 20px; padding: 20px }
.card { width: 280px; height: 160px; background: #dde }
.tall { height: 3000px }
</style><div class="row">${["one", "two", "three", "four"]
  .map((name) => `<div class="card" id="${name}">${name}</div>`)
  .join("")}</div><div class="tall">below</div>`;

async function withFolderOpen(
  work: (
    page: Page,
    app: ElectronApplication,
    agent: InMemoryMcpClient,
    folder: string,
  ) => Promise<void>,
): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-close-up-"));
  const folder = path.join(root, "folder");
  await fs.mkdir(folder);
  const files = {
    "code.ts": "const one = 1;\n",
    "page.md": LINES,
    "diagram.html": DIAGRAM,
    "wide.svg": PICTURE,
  };
  for (const [name, text] of Object.entries(files)) {
    await fs.writeFile(path.join(folder, name), text);
  }
  const endpoint = resolveLocalIpcEndpoint({
    profile: `closeup${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
  });
  const app = await launchHiddenDesktopApp({
    profile: endpoint.profile,
    stateDir: endpoint.stateDir,
    openFolderPath: folder,
  });
  try {
    app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
    const page = await app.firstWindow();
    await page.waitForSelector(READY_WINDOW_SELECTOR);
    const { agent } = await connectAgentInT3Code(endpoint, root, folder);
    try {
      await page.getByRole("button", { name: "Write to the agent" }).waitFor();
      await work(page, app, agent, folder);
    } finally {
      await agent.close();
    }
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(what: Locator): Promise<Box | null> {
  const frame = await what.page().locator("iframe").elementHandles();
  const inside = await what.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height, isInFrame: window.parent !== window };
  });
  if (!inside.isInFrame || !frame[0]) {
    return what.boundingBox();
  }
  const outer = (await frame[0].boundingBox())!;
  const scale =
    outer.width / (await frame[0].evaluate((element) => (element as HTMLElement).clientWidth));
  return {
    x: outer.x + inside.x * scale,
    y: outer.y + inside.y * scale,
    width: inside.width * scale,
    height: inside.height * scale,
  };
}

async function stillBoxOf(what: Locator): Promise<Box> {
  await what.waitFor();
  await whenStill(what.page());
  return (await boxOf(what))!;
}

function sheet(page: Page, name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

async function open(page: Page, name: string): Promise<Locator> {
  await page.getByRole("treeitem", { name, exact: true }).click();
  const opened = sheet(page, name);
  await opened.and(page.locator("[data-shown]")).waitFor();
  return opened;
}

function closeUp(sheetShown: Locator): Locator {
  return sheetShown.getByRole("button", { name: "Close-up" });
}

function isNear(one: Box, other: Box): boolean {
  return (["x", "y", "width", "height"] as const).every(
    (side) => Math.abs(one[side] - other[side]) < CLOSE_TO,
  );
}

async function turnWheelInside(
  inPage: Locator,
  turn: Pick<WheelEventInit, "deltaY" | "ctrlKey" | "altKey" | "clientX" | "clientY">,
): Promise<void> {
  await inPage.evaluate((element, about) => {
    element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...about }));
  }, turn);
}

async function pinchAt(page: Page, x: number, y: number): Promise<void> {
  await page.mouse.move(x, y);
  await page.keyboard.down("Control");
  for (let turn = 0; turn < 3; turn++) {
    await turnWheel(page, -100);
  }
  await page.keyboard.up("Control");
}

it.concurrent("fills the window with a page for a while, zooms where you point, and leaves the window as it was", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const shown = await open(page, "page.md");
    await shown.getByRole("button", { name: "Put in the stash" }).click();
    await open(page, "code.ts");
    await page.getByRole("button", { name: /^Stash/ }).click();
    await shown.locator("header").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show on the right" }).click();
    await shown.getByRole("radio", { name: "Text" }).click();
    const code = await stillBoxOf(sheet(page, "code.ts"));
    const before = await stillBoxOf(shown);

    await closeUp(shown).click();
    const desk = (await page.locator("[data-desk]").boundingBox())!;
    const inner = await page.evaluate(() => window.innerWidth);
    expect(desk.width).toBe(inner);
    expect(isNear(await stillBoxOf(shown), desk)).toBe(true);
    expect(await page.getByRole("tree").isVisible()).toBe(false);

    const line = shown.getByRole("article").getByText("Line 5 of the page.");
    const at = await stillBoxOf(line);
    await pinchAt(page, at.x + 40, at.y + 10);
    const nearer = await stillBoxOf(line);
    const zoom = nearer.width / at.width;
    expect(zoom).toBeGreaterThan(1.8);
    expect(Math.abs(nearer.x + 40 * zoom - (at.x + 40))).toBeLessThan(CLOSE_TO);
    expect(Math.abs(nearer.y + 10 * zoom - (at.y + 10))).toBeLessThan(CLOSE_TO);

    await shown.getByRole("button", { name: /back to 100 %/ }).click();
    expect(isNear(await stillBoxOf(line), at)).toBe(true);
    await page.keyboard.press("ControlOrMeta+=");
    expect((await stillBoxOf(line)).width).toBeGreaterThan(at.width * 1.2);

    await page.keyboard.press("Escape");
    expect(isNear(await stillBoxOf(shown), before)).toBe(true);
    expect(isNear(await stillBoxOf(sheet(page, "code.ts")), code)).toBe(true);
    expect(await shown.getByRole("radio", { name: "Text", checked: true }).count()).toBe(1);
    expect(await page.getByRole("tree").isVisible()).toBe(true);
  });
});

it.concurrent("shows a file going from close-up to the stash when another takes its place", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const shown = await open(page, "page.md");
    await shown.getByRole("radio", { name: "Text" }).click();
    await shown.locator(".irudd-editor-row").first().click();
    await page.keyboard.type("more ");
    await shown.getByText("Unsaved").waitFor();
    await closeUp(shown).click();
    await stillBoxOf(shown);
    const wayOut = await shown.evaluateHandle((element) => {
      const seen: boolean[] = [];
      new MutationObserver(() => {
        if (element.hasAttribute("data-leaving")) {
          seen.push(document.querySelector(".stash-edge[data-shown]") !== null);
        }
      }).observe(element, { attributeFilter: ["data-leaving", "style"] });
      return seen;
    });
    await page.keyboard.press("ControlOrMeta+n");
    await stillBoxOf(sheet(page, "New file"));
    const seen = await wayOut.jsonValue();
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.at(-1)).toBe(true);
    expect(await page.locator(".stash-edge[data-shown]").count()).toBe(0);
  });
});

it.concurrent("keeps a mark on what it was drawn on in an HTML page that lays itself out anew", async ({
  expect,
}) => {
  await withFolderOpen(async (page, app) => {
    const shown = await open(page, "diagram.html");
    await shown.getByRole("radio", { name: "Preview" }).click();
    const card = page.frameLocator("iframe").locator("#four");
    const narrow = await stillBoxOf(card);
    await page.getByRole("radio", { name: "Mark a box" }).click();
    await page.mouse.move(narrow.x + 10, narrow.y + 10);
    await page.mouse.down();
    await moveMouse(page, narrow.x + 200, narrow.y + 120, { steps: 4 });
    await page.mouse.up();
    await page.getByRole("textbox", { name: "Words for mark 1" }).press("Enter");
    const mark = shown.getByRole("button", { name: "Write on mark 1" });
    const drawn = await stillBoxOf(mark);
    await page.getByRole("radio", { name: "Read and type" }).click();

    await closeUp(shown).click();
    const wide = await stillBoxOf(card);
    const moved = await stillBoxOf(mark);
    expect(wide.x).toBeGreaterThan(narrow.x + 100);
    expect(Math.abs(moved.x - wide.x - (drawn.x - narrow.x))).toBeLessThan(CLOSE_TO);
    expect(Math.abs(moved.y - wide.y - (drawn.y - narrow.y))).toBeLessThan(CLOSE_TO);

    await page.mouse.move(wide.x + 50, wide.y + 50);
    await turnWheelInside(card, { deltaY: -90, ctrlKey: true, clientX: 1_000, clientY: 60 });
    await turnWheelInside(card, { deltaY: -90, ctrlKey: true, clientX: 1_000, clientY: 60 });
    await turnWheelInside(card, { deltaY: -90, ctrlKey: true, clientX: 1_000, clientY: 60 });
    await expect
      .poll(async () => (await stillBoxOf(card)).width, { timeout: STEP_TIMEOUT_MS })
      .toBeGreaterThan(wide.width * 1.8);
    const nearer = await stillBoxOf(card);
    await turnWheelInside(card, { deltaY: 200 });
    const lower = await stillBoxOf(card);
    expect(Math.abs(lower.y - (nearer.y - 200))).toBeLessThan(CLOSE_TO);
    await turnWheelInside(card, { deltaY: 5_000 });
    const below = page.frameLocator("iframe").getByText("below");
    expect((await stillBoxOf(below)).y).toBeLessThan(lower.y - 1_000);

    await shown.getByRole("button", { name: /back to 100 %/ }).click();
    await page.locator("iframe").focus();
    await app.evaluate(({ BrowserWindow }, modifier) => {
      const [window] = BrowserWindow.getAllWindows();
      window?.webContents.sendInputEvent({ type: "keyDown", keyCode: "=", modifiers: [modifier] });
    }, PRIMARY);
    await shown.getByRole("button", { name: "125 %, back to 100 %" }).waitFor();

    await closeUp(shown).click();
    const [backCard, backMark] = [await stillBoxOf(card), await stillBoxOf(mark)];
    expect(Math.abs(backMark.y - backCard.y - (drawn.y - narrow.y))).toBeLessThan(CLOSE_TO);
  });
});

it.concurrent("puts an HTML page away by a swipe over it, when that is the chosen gesture", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await page.getByRole("button", { name: "Drawer" }).click();
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("radio", { name: /and swipe up anywhere$/ }).click();
    await page.getByRole("button", { name: "Close the drawer" }).click();
    const shown = await open(page, "diagram.html");
    await shown.getByRole("radio", { name: "Preview" }).click();
    const card = page.frameLocator("iframe").locator("#one");
    const { x, y } = await stillBoxOf(card);
    await page.mouse.move(x + 20, y + 20);
    const farEnough = 200;

    await turnWheelInside(card, { deltaY: farEnough, altKey: false });
    await stillBoxOf(card);
    expect(await page.getByRole("button", { name: "Stash 0" }).count()).toBe(1);
    await turnWheelInside(card, { deltaY: farEnough, altKey: true });
    await page.getByRole("button", { name: "Stash 1" }).waitFor();
  });
});

it.concurrent("shows a picture whole, and lets you drag it when it is zoomed", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const shown = await open(page, "wide.svg");
    await shown.getByRole("radio", { name: "Preview" }).click();
    const picture = shown.getByRole("img", { name: "wide.svg" });
    const small = await stillBoxOf(picture);
    await page.keyboard.press("ControlOrMeta+e");
    const large = await stillBoxOf(picture);
    const desk = (await page.locator("[data-desk]").boundingBox())!;
    expect(large.width).toBeGreaterThan(small.width);
    expect(large.y + large.height).toBeLessThan(desk.y + desk.height);

    const middle = { x: large.x + large.width / 2, y: large.y + large.height / 2 };
    await pinchAt(page, middle.x, middle.y);
    const zoomed = await stillBoxOf(picture);
    await page.mouse.down();
    await moveMouse(page, middle.x + 90, middle.y + 60, { steps: 5 });
    await page.mouse.up();
    const dragged = await stillBoxOf(picture);
    expect(dragged.x - zoomed.x).toBeGreaterThan(80);
    expect(dragged.y - zoomed.y).toBeGreaterThan(50);
  });
});

it.concurrent("lets you move the message box out of the way, and keeps it in the window", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await open(page, "code.ts");
    await sheet(page, "code.ts").locator(".irudd-editor-line-text").first().click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("ControlOrMeta+Shift+M");
    await page.getByRole("textbox", { name: "Words for mark 1" }).press("Enter");
    const box = page.getByRole("form", { name: "Message to the agent" });
    const home = await stillBoxOf(box);
    const desk = (await page.locator("[data-desk]").boundingBox())!;
    const drag = async (from: Box, dx: number, dy: number): Promise<void> => {
      const at = { x: from.x + from.width / 2, y: from.y + 8 };
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x + dx, at.y + dy, { steps: 6 });
      await page.mouse.up();
    };

    await drag(home, -90, -200);
    const aside = await stillBoxOf(box);
    expect(Math.abs(aside.x - (home.x - 90))).toBeLessThan(CLOSE_TO);
    expect(Math.abs(aside.y - (home.y - 200))).toBeLessThan(CLOSE_TO);

    await box.getByRole("textbox").fill("one\ntwo\nthree\nfour");
    await drag(await stillBoxOf(box), 3_000, -3_000);
    const corner = await stillBoxOf(box);
    expect(corner.x + corner.width).toBeLessThan(desk.x + desk.width);
    expect(corner.y).toBeGreaterThan(desk.y);

    await box.dblclick({ position: { x: corner.width / 2, y: 6 } });
    const back = await stillBoxOf(box);
    expect(Math.abs(back.x - home.x)).toBeLessThan(CLOSE_TO);
    expect(Math.abs(back.y + back.height - (home.y + home.height))).toBeLessThan(CLOSE_TO);
  });
});

it.concurrent("focuses the preview pane and syncs scroll position when entering close-up before PagePane has loaded", async ({
  expect,
}) => {
  await withFolderOpen(async (page, _app, agent, folder) => {
    await agent.request("tools/call", {
      name: "editor_open",
      arguments: {
        filePath: path.join(folder, "page.md"),
        line: 70,
      },
    });
    const shown = sheet(page, "page.md");
    await shown.locator(".text-host").waitFor();
    await expect
      .poll(() => shown.locator(".text-host").evaluate((el) => el.scrollTop))
      .toBeGreaterThan(200);

    await closeUp(shown).click();
    const pagePane = shown.locator(".page-pane");
    await pagePane.waitFor();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.matches(".page-pane") ?? false))
      .toBe(true);
    await expect.poll(() => pagePane.evaluate((el) => el.scrollTop)).toBeGreaterThan(150);
  });
});
