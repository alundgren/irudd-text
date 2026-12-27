import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import { it } from "vite-plus/test";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";
import { moveMouse, resizeWindow, turnWheel, whenStill } from "../tools/window-signals.ts";

const STEP_TIMEOUT_MS = 8_000;
const MOST_REQUESTS_PER_FRAME = 4;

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
    await openFromList(page, "looking.txt");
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

function sheetIn(page: Page, name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

async function openFromList(page: Page, name: string): Promise<Locator> {
  await page.getByRole("treeitem", { name }).click();
  const sheet = sheetIn(page, name);
  await sheet.and(page.locator("[data-shown]")).waitFor();
  return sheet;
}

async function putInStash(page: Page, ...names: readonly string[]): Promise<void> {
  for (const name of names) {
    const sheet = await openFromList(page, name);
    await sheet.getByRole("button", { name: "Put in the stash" }).click();
  }
  await expectStash(page, false);
  await openStash(page);
}

function shortNames(sheets: Locator): Promise<string> {
  return sheets.evaluateAll((elements) =>
    elements
      .map((element) => {
        const { left, top } = element.getBoundingClientRect();
        const name = element.getAttribute("aria-label") ?? element.textContent ?? "";
        return { name: name.split(".")[0]!, left: Math.round(left), top: Math.round(top) };
      })
      .toSorted((one, other) => one.top - other.top || one.left - other.left)
      .map(({ name }) => name)
      .join(" "),
  );
}

function inWindow(page: Page): Promise<string> {
  return shortNames(page.locator("[data-sheet][data-shown]"));
}

function inStash(page: Page): Promise<string> {
  return shortNames(page.locator("[data-sheet]:not([data-shown])"));
}

function stashIsOpen(page: Page): Promise<boolean> {
  return page.locator("[data-desk][data-stash-open]").count().then(Boolean);
}

async function openStash(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^Stash \d/, pressed: false }).click();
  await expectStash(page, true);
}

async function expectStash(page: Page, isOpen: boolean): Promise<void> {
  const desk = isOpen ? "[data-desk][data-stash-open]" : "[data-desk]:not([data-stash-open])";
  await page.locator(desk).waitFor();
  await whenStill(page);
}

async function pickUp(page: Page, what: Locator): Promise<{ x: number; y: number }> {
  await whenStill(page);
  const box = (await what.boundingBox())!;
  const at = { x: box.x + Math.min(60, box.width / 3), y: box.y + Math.min(16, box.height / 2) };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await moveMouse(page, at.x + 12, at.y + 12, { steps: 3 });
  return at;
}

async function moveOverWindow(page: Page, part: number): Promise<void> {
  const desk = (await page.locator("[data-desk]").boundingBox())!;
  await moveMouse(page, desk.x + desk.width * part, desk.y + desk.height / 2, { steps: 6 });
}

async function moveOverBar(page: Page, part: "left" | "full" | "right"): Promise<void> {
  await whenStill(page);
  const box = (await page.locator(`.stash-bar [data-part="${part}"]`).boundingBox())!;
  const x = part === "full" ? box.x + 12 : box.x + box.width / 2;
  await moveMouse(page, x, box.y + box.height / 2, { steps: 6 });
}

function middleOf(page: Page): Locator {
  return page.getByRole("separator", { name: /^Between/ });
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

it.concurrent("shows the file you click in place of the last, unless the last is in the stash or unsaved", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const looking = sheetIn(page, "looking.txt");
    await looking.locator(".irudd-editor-line-text").nth(1).click();
    expect(await looking.locator(".irudd-editor-row[data-current-line]").allTextContents()).toEqual(
      ["2two"],
    );
    await openFromList(page, "other.txt");
    await looking.waitFor({ state: "detached" });
    await expect.poll(() => inStash(page)).toBe("");

    await putInStash(page, "other.txt");
    await page.getByRole("button", { name: "Stash 1" }).waitFor();
    const third = await openFromList(page, "third.txt");
    await expectStash(page, false);

    await third.locator(".irudd-editor-row").first().click();
    await page.keyboard.type(" words");
    await third.getByText("Unsaved").waitFor();
    await openFromList(page, "looking.txt");
    await page.getByRole("button", { name: "Stash 2" }).waitFor();
    await openStash(page);
    await expect.poll(() => inStash(page)).toBe("other third");
    await page.keyboard.press("Escape");
    await expectStash(page, false);

    await page.keyboard.press("ControlOrMeta+j");
    await expect.poll(() => inWindow(page)).toBe("third");
    await page.keyboard.type(" more");
    await expect
      .poll(() => third.locator(".irudd-editor-line-text").first().textContent())
      .toBe("one words more");
  });
});

it.concurrent("takes files down from the stash, one that fills the window or two that share it", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await putInStash(page, "looking.txt", "other.txt", "third.txt");
    await expect.poll(() => inStash(page)).toBe("looking other third");

    await sheetIn(page, "other.txt").click();
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("other");

    await openStash(page);
    await expect.poll(() => inStash(page)).toBe("looking third");
    await pickUp(page, sheetIn(page, "third.txt"));
    await moveOverBar(page, "left");
    await page.locator('.stash-bar [data-part="left"][data-hit]').waitFor();
    await page.mouse.up();
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("third other");

    const third = sheetIn(page, "third.txt");
    const other = sheetIn(page, "other.txt");
    await expect.poll(async () => (await widthOf(other)) - (await widthOf(third))).toBe(0);
    const half = await widthOf(third);
    await middleOf(page).hover();
    await whenStill(page);
    const middle = (await middleOf(page).boundingBox())!;
    const y = middle.y + middle.height / 2;
    await page.mouse.down();
    await moveMouse(page, middle.x + middle.width / 2 + 60, y, { steps: 4 });
    expect(await animationRequestsPerFrame(page)).toBeLessThan(MOST_REQUESTS_PER_FRAME);
    await page.mouse.up();
    await expect.poll(() => widthOf(third)).toBeGreaterThan(half + 50);
    await whenStill(page);
    expect((await widthOf(other)) + (await widthOf(third))).toBe(2 * half);

    await openStash(page);
    await pickUp(page, sheetIn(page, "looking.txt"));
    await moveOverBar(page, "full");
    await page.mouse.up();
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("looking");
  });
});

it.concurrent("keeps the first of two files on the side you drop it, and goes down with the second", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const standsIn = async (name: string, part: string): Promise<boolean> => {
      const sheet = (await sheetIn(page, name).boundingBox())!;
      const place = (await page.locator(`.stash-bar [data-part="${part}"]`).boundingBox())!;
      return Math.abs(sheet.x - place.x) < 2 && Math.abs(sheet.width - place.width) < 2;
    };
    const drop = async (name: string, part: "left" | "full" | "right"): Promise<void> => {
      await pickUp(page, sheetIn(page, name));
      await moveOverBar(page, part);
      await page.locator(`.stash-bar [data-part="${part}"][data-hit]`).waitFor();
      await page.mouse.up();
    };
    await putInStash(page, "looking.txt", "other.txt");
    await openFromList(page, "third.txt");
    await expectStash(page, false);
    await openStash(page);
    await expect.poll(() => standsIn("third.txt", "full")).toBe(true);

    await drop("third.txt", "right");
    await expect.poll(() => standsIn("third.txt", "right")).toBe(true);
    expect(await stashIsOpen(page)).toBe(true);
    await drop("looking.txt", "right");
    await expect.poll(() => standsIn("looking.txt", "right")).toBe(true);
    await expect.poll(() => inWindow(page)).toBe("looking");
    expect(await stashIsOpen(page)).toBe(true);

    await drop("other.txt", "left");
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("other looking");

    await openStash(page);
    await sheetIn(page, "other.txt").click({ button: "right", position: { x: 40, y: 15 } });
    await page.getByRole("menuitem", { name: "Put in the stash" }).click();
    await expect.poll(() => standsIn("looking.txt", "right")).toBe(true);
    await page.keyboard.press("Escape");
    await expectStash(page, false);
    await openStash(page);
    await expect.poll(() => standsIn("looking.txt", "full")).toBe(true);
  });
});

it.concurrent("takes files down with a click on the places along the bottom of a card", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const partOn = (name: string, part: "left" | "full window" | "right"): Locator =>
      sheetIn(page, name).getByRole("button", { name: new RegExp(`${part}$`) });
    const seen = (part: Locator): Promise<string> =>
      part.evaluate((element) => getComputedStyle(element.parentElement!).opacity);
    await putInStash(page, "looking.txt", "other.txt", "third.txt");

    await page.mouse.move(4, 4);
    await expect.poll(() => seen(partOn("other.txt", "left"))).toBe("0");
    await sheetIn(page, "other.txt").locator("h2").hover();
    await expect.poll(() => seen(partOn("other.txt", "left"))).toBe("1");
    expect(await seen(partOn("third.txt", "left"))).toBe("0");

    await partOn("other.txt", "right").dblclick();
    await expect.poll(() => inWindow(page)).toBe("other");
    expect(await stashIsOpen(page)).toBe(true);
    expect(await partOn("other.txt", "left").count()).toBe(0);
    await partOn("third.txt", "left").click();
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("third other");
    await sheetIn(page, "third.txt").locator(":focus").waitFor({ state: "attached" });

    await openStash(page);
    const wobbly = (await partOn("looking.txt", "full window").boundingBox())!;
    const at = { x: wobbly.x + wobbly.width / 2, y: wobbly.y + wobbly.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await moveMouse(page, at.x + 9, at.y + 5, { steps: 3 });
    await page.mouse.up();
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("looking");

    await openStash(page);
    await partOn("other.txt", "full window").hover();
    await page.mouse.down();
    await moveOverBar(page, "right");
    await page.locator('.stash-bar [data-part="right"][data-hit]').waitFor();
    await page.mouse.up();
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("looking other");
  });
});

it.concurrent("takes a file all the way out of sight before it is gone into the stash", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    interface WayOut {
      readonly heights: readonly string[];
      readonly lastBottom: number;
    }
    const watchWayOut = async (name: string, putAway: () => Promise<void>): Promise<WayOut> => {
      const watched = await sheetIn(page, name).evaluateHandle((element) => {
        const { style } = element as HTMLElement;
        const heights = new Set<string>();
        const wayOut = new Promise<WayOut>((resolve) => {
          const observer = new MutationObserver((changes) => {
            const isLeaving = element.hasAttribute("data-leaving");
            const hasLeft = changes.some((change) => change.attributeName === "data-leaving");
            if (isLeaving || hasLeft) {
              heights.add(style.height);
            }
            if (!isLeaving && hasLeft) {
              const { f: top, d: zoom } = new DOMMatrix(style.transform);
              observer.disconnect();
              resolve({ heights: [...heights], lastBottom: top + parseFloat(style.height) * zoom });
            }
          });
          observer.observe(element, { attributeFilter: ["data-leaving", "style"] });
        });
        return { wayOut };
      });
      await putAway();
      return watched.evaluate(({ wayOut }) => wayOut);
    };

    const byButton = await watchWayOut("looking.txt", () =>
      sheetIn(page, "looking.txt").getByRole("button", { name: "Put in the stash" }).click(),
    );
    expect(byButton.heights).toHaveLength(1);
    expect(byButton.lastBottom).toBeLessThan(0);

    await openFromList(page, "other.txt");
    const byHand = await watchWayOut("other.txt", async () => {
      const at = await pickUp(page, sheetIn(page, "other.txt").locator("h2"));
      await moveOverWindow(page, 0.5);
      const desk = (await page.locator("[data-desk]").boundingBox())!;
      await moveMouse(page, at.x, desk.y + 12, { steps: 6 });
      await page.locator(".stash-edge[data-hit]").waitFor();
      await whenStill(page);
      await page.mouse.up();
    });
    expect(byHand.heights).toHaveLength(1);
    expect(byHand.lastBottom).toBeLessThan(0);
  });
});

it.concurrent("shows a file going to the stash when another takes its place", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const looking = sheetIn(page, "looking.txt");
    await looking.locator(".irudd-editor-row").first().click();
    await page.keyboard.type("more ");
    await looking.getByText("Unsaved").waitFor();
    await whenStill(page);
    const watched = await page.locator("[data-desk]").evaluateHandle((desk) => {
      const seen: { readonly gap: number; readonly saysStash: boolean }[] = [];
      const look = (): void => {
        const leaving = desk.querySelector<HTMLElement>("[data-sheet][data-leaving]");
        const shown = desk.querySelector<HTMLElement>("[data-sheet][data-shown]");
        if (leaving && shown) {
          const { f: top, d: zoom } = new DOMMatrix(leaving.style.transform);
          const bottom = top + parseFloat(leaving.style.height) * zoom;
          const gap = new DOMMatrix(shown.style.transform).f - bottom;
          seen.push({ gap, saysStash: desk.querySelector(".stash-edge[data-shown]") !== null });
        }
      };
      new MutationObserver(look).observe(desk, {
        attributeFilter: ["data-leaving", "data-shown", "style"],
        subtree: true,
      });
      return seen;
    });

    await openFromList(page, "other.txt");
    await whenStill(page);
    const seen = await watched.jsonValue();
    expect(seen.length).toBeGreaterThan(3);
    expect(Math.min(...seen.map(({ gap }) => gap))).toBeGreaterThanOrEqual(0);
    expect(seen.at(-1)!.saysStash).toBe(true);
    await page.locator(".stash-edge:not([data-shown])").waitFor({ state: "attached" });

    await openFromList(page, "third.txt");
    await sheetIn(page, "other.txt").waitFor({ state: "detached" });
    await whenStill(page);
    expect(await watched.evaluate((all) => all.length)).toBe(seen.length);
  });
});

it.concurrent("takes the stash edge away again when the stash opens before a file is gone", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const looking = sheetIn(page, "looking.txt");
    const at = await pickUp(page, looking.locator("h2"));
    await moveOverWindow(page, 0.5);
    const desk = (await page.locator("[data-desk]").boundingBox())!;
    await moveMouse(page, at.x, desk.y + 12, { steps: 6 });
    await page.locator(".stash-edge[data-hit]").waitFor();
    await whenStill(page);
    await looking.evaluate((element) => {
      new MutationObserver((_changes, observer) => {
        observer.disconnect();
        document.querySelector<HTMLElement>(".stash-button")!.click();
      }).observe(element, { attributeFilter: ["data-leaving"] });
    });
    await page.mouse.up();
    await expectStash(page, true);
    await page.keyboard.press("Escape");
    await expectStash(page, false);
    expect(await page.locator(".stash-edge[data-shown]").count()).toBe(0);
  });
});

it.concurrent("scrolls the stash all the way for each turn of the wheel", async ({ expect }) => {
  await withFolderOpen(async (page, app) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await putInStash(page, "looking.txt", "other.txt", "third.txt");
    await resizeWindow(app, page, { width: 480, height: 420 });
    await whenStill(page);
    const header = sheetIn(page, "looking.txt").locator("header");
    const before = (await header.boundingBox())!;
    await moveMouse(page, before.x + 20, before.y + 10);
    for (const turned of [30, 60]) {
      await turnWheel(page, 30);
      await whenStill(page);
      const after = (await header.boundingBox())!;
      expect(Math.round(before.y - after.y)).toBe(turned);
    }
  });
});

it.concurrent("only moves the left edge of a file when the list beside it comes, goes or is dragged", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await whenStill(page);
    const edgesDuring = async (change: () => Promise<void>) => {
      const watching = await page.evaluateHandle(() => {
        const seen: { left: number; right: number; gap: number }[] = [];
        const painted = new MessageChannel();
        let isWatching = true;
        painted.port1.onmessage = () => {
          const sheet = document.querySelector("[data-sheet][data-shown]");
          if (!sheet) {
            return;
          }
          const { left, right } = sheet.getBoundingClientRect();
          const list = document.querySelector("[data-file-list]")?.getBoundingClientRect();
          seen.push({ left, right, gap: left - (list?.right ?? 0) });
        };
        const look = (): void => {
          painted.port2.postMessage(undefined);
          if (isWatching) {
            requestAnimationFrame(look);
          }
        };
        look();
        return {
          stop: () => {
            isWatching = false;
            painted.port1.close();
            return seen;
          },
        };
      });
      await change();
      await whenStill(page);
      return watching.evaluate(({ stop }) => stop());
    };
    const files = page.getByRole("button", { name: "Files", exact: true });
    const isSorted = (values: readonly number[]): boolean =>
      values.every((value, index) => index === 0 || values[index - 1]! <= value);

    const hiding = await edgesDuring(() => files.click());
    expect(await page.locator("[data-file-list]").count()).toBe(0);
    const showing = await edgesDuring(() => files.click());
    const listEdge = (await page.locator(".files-edge").boundingBox())!;
    const at = { x: listEdge.x + listEdge.width / 2, y: listEdge.y + 200 };
    const dragging = await edgesDuring(async () => {
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await moveMouse(page, at.x + 90, at.y, { steps: 9 });
      await page.mouse.up();
    });
    const rightAfterPicking = await edgesDuring(async () => {
      await openFromList(page, "other.txt");
      await files.click();
    });

    const [{ right, gap }] = hiding as [(typeof hiding)[number]];
    for (const edges of [hiding, showing, dragging, rightAfterPicking]) {
      expect(new Set(edges.map((edge) => edge.right))).toEqual(new Set([right]));
      expect(new Set(edges.map((edge) => edge.gap))).toEqual(new Set([gap]));
      expect(new Set(edges.map((edge) => edge.left)).size).toBeGreaterThan(3);
    }
    expect(isSorted(hiding.map((edge) => -edge.left))).toBe(true);
    expect(isSorted(showing.map((edge) => edge.left))).toBe(true);
  });
});

it.concurrent("scrolls the stash from where it is seen after the file list goes", async ({
  expect,
}) => {
  await withFolderOpen(async (page, app) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await putInStash(page, "looking.txt", "other.txt", "third.txt");
    await resizeWindow(app, page, { width: 700, height: 360 });
    const header = sheetIn(page, "third.txt").locator("header");
    const desk = (await page.locator("[data-desk]").boundingBox())!;
    await moveMouse(page, desk.x + desk.width / 2, desk.y + 80);
    await turnWheel(page, 2_000);
    await whenStill(page);
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await whenStill(page);
    const before = (await header.boundingBox())!;
    await moveMouse(page, desk.x + desk.width / 2, desk.y + 90);
    await turnWheel(page, -10);
    await whenStill(page);
    expect((await header.boundingBox())!.y - before.y).toBeCloseTo(10, 0);
  });
});

it.concurrent("moves and shrinks a file in step when the stash opens", async ({ expect }) => {
  await withFolderOpen(async (page) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await whenStill(page);
    const steps = await sheetIn(page, "looking.txt").evaluateHandle((element) => {
      const { style } = element as HTMLElement;
      const seen: { top: number; width: number; height: number }[] = [];
      const look = (): void => {
        const { f: top, d: zoom } = new DOMMatrix(style.transform);
        const width = element.getBoundingClientRect().width;
        seen.push({ top, width, height: parseFloat(style.height) * zoom });
      };
      look();
      new MutationObserver(look).observe(element, { attributeFilter: ["style"] });
      return seen;
    });
    await openStash(page);

    const seen = await steps.jsonValue();
    const first = seen[0]!;
    const last = seen.at(-1)!;
    const partDone = (step: typeof first, key: keyof typeof first): number =>
      (step[key] - first[key]) / (last[key] - first[key]);
    expect(seen.length).toBeGreaterThan(3);
    expect(Math.abs(last.height - first.height)).toBeGreaterThan(100);
    for (const step of seen) {
      expect(partDone(step, "height")).toBeCloseTo(partDone(step, "top"), 1);
      expect(partDone(step, "width")).toBeCloseTo(partDone(step, "top"), 1);
    }
  });
});

it.concurrent("keeps your place at the end of a long file through the stash", async ({
  expect,
}) => {
  await withFolderOpen(async (page, app) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-long-"));
    const longFile = path.join(folder, "long.txt");
    await fs.writeFile(longFile, "a line\n".repeat(300));
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filePath] });
    }, longFile);
    await page.keyboard.press("ControlOrMeta+o");
    const sheet = sheetIn(page, "long.txt");
    const host = sheet.locator(".text-host");
    await sheet.locator(".irudd-editor-line-text").first().waitFor();
    await whenStill(page);
    const topOf = (): Promise<number> => host.evaluate((element) => element.scrollTop);

    await host.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const atEnd = await topOf();
    for (const place of [atEnd, atEnd - 60]) {
      await host.evaluate((element, top) => {
        element.scrollTop = top;
      }, place);
      await expect.poll(topOf).toBe(place);
      await sheet.getByRole("button", { name: "Put in the stash" }).click();
      await sheet.waitFor({ state: "detached" });
      await openStash(page);
      await sheet.locator("h2").click();
      await expectStash(page, false);
      expect(await topOf()).toBe(place);
    }
    await fs.rm(folder, { recursive: true, force: true });
  });
});

it.concurrent("leaves the window empty when the last file in it is closed", async ({ expect }) => {
  await withFolderOpen(async (page) => {
    await putInStash(page, "other.txt");
    const looking = await openFromList(page, "looking.txt");
    await looking.getByRole("button", { name: "Close looking.txt" }).click();
    await expectStash(page, false);
    expect(await inWindow(page)).toBe("");
    await page.getByRole("button", { name: "Stash 1" }).waitFor();
    await openStash(page);
    expect(await inStash(page)).toBe("other");
    await page.keyboard.press("Escape");
    await expectStash(page, false);
    await openFromList(page, "third.txt");
    expect(await inWindow(page)).toBe("third");
  });
});

it.concurrent("puts a file away when you pull its top edge up, and lets go of it on Escape", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await putInStash(page, "other.txt");
    const looking = await openFromList(page, "looking.txt");
    await expectStash(page, false);
    const at = await pickUp(page, looking.locator("header"));
    await moveMouse(page, at.x, at.y + 140, { steps: 5 });
    await moveMouse(page, at.x, at.y - 10, { steps: 5 });
    await page.locator(".stash-edge[data-hit]").waitFor();
    expect(await stashIsOpen(page)).toBe(false);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await whenStill(page);
    await expect.poll(() => inWindow(page)).toBe("looking");

    await pickUp(page, looking.locator("header"));
    await moveMouse(page, at.x, at.y + 140, { steps: 5 });
    await moveMouse(page, at.x, at.y - 10, { steps: 5 });
    await page.mouse.up();
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("");
    await openStash(page);
    await expect.poll(() => inStash(page)).toBe("other looking");
  });
});

it.concurrent("finds files in the stash as you type, and takes the one it picked down on Enter", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await putInStash(page, "looking.txt", "other.txt", "third.txt");
    const search = page.getByRole("textbox", { name: "Find in the stash" });
    await page.keyboard.type("oth");
    expect(await search.inputValue()).toBe("oth");
    await sheetIn(page, "other.txt").and(page.locator("[data-picked]")).waitFor();
    await page.keyboard.press("Enter");
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("other");
    await sheetIn(page, "other.txt").locator(":focus").waitFor({ state: "attached" });

    await openStash(page);
    expect(await search.inputValue()).toBe("");
    await page.keyboard.type("nothing like it");
    await page.getByText("No file in the stash has that name.").waitFor();
    await page.keyboard.press("Escape");
    expect(await search.inputValue()).toBe("");
    expect(await stashIsOpen(page)).toBe(true);
    await page.keyboard.press("Escape");
    await expectStash(page, false);
  });
});

it.concurrent("draws files in the stash as pictures, and lets you type again in one you take down", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const sheet = sheetIn(page, "looking.txt");
    const rows = sheet.locator(".irudd-editor-row:visible");
    await rows.first().waitFor();
    expect(
      await sheet
        .locator(".text-host")
        .evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop]),
    ).toEqual([0, 0]);

    await putInStash(page, "looking.txt", "other.txt");
    await sheet.locator("canvas:not(.irudd-editor-caret)").waitFor();
    expect(await rows.count()).toBe(0);

    await sheet.click();
    await sheet.locator("canvas:not(.irudd-editor-caret)").waitFor({ state: "hidden" });
    await sheet.locator(":focus").waitFor({ state: "attached" });
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("zero ");
    await expect.poll(() => rows.first().textContent()).toBe("1zero one");
  });
});

it.concurrent("lays the stash out by hand, and undoes each step in it", async ({ expect }) => {
  await withFolderOpen(async (page) => {
    await putInStash(page, "looking.txt", "other.txt", "third.txt");
    const order = (names: string) => expect.poll(() => inStash(page)).toBe(names);
    const look = (await sheetIn(page, "looking.txt").boundingBox())!;

    await pickUp(page, sheetIn(page, "other.txt"));
    await moveMouse(page, look.x + 30, look.y + 40, { steps: 6 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await order("looking other third");
    expect(await stashIsOpen(page)).toBe(true);

    await pickUp(page, sheetIn(page, "other.txt"));
    await moveMouse(page, look.x + 30, look.y + 40, { steps: 6 });
    await page.mouse.up();
    await order("other looking third");
    await whenStill(page);

    await pickUp(page, sheetIn(page, "looking.txt"));
    await moveMouse(page, 60, 300, { steps: 6 });
    await page.getByText("Drop here to close it").waitFor();
    await page.mouse.up();
    await order("other third");

    await page.keyboard.press("ControlOrMeta+z");
    await order("other looking third");
    await page.keyboard.press("ControlOrMeta+z");
    await order("looking other third");
  });
});

it.concurrent("says where a file dragged from the list can go, and puts it where you let go of it", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const bar = page.locator(".window-bar[data-shown]");
    const inList = (name: string): Locator => page.getByRole("treeitem", { name });
    const words = (): Promise<readonly string[]> => bar.locator("[data-part]").allInnerTexts();
    const isAimedAt = (part: string): Promise<void> =>
      bar.locator(`[data-part="${part}"][data-hit]`).waitFor();

    await pickUp(page, inList("other.txt"));
    await bar.waitFor();
    expect(await words()).toEqual([
      "Left\nBeside looking.txt",
      "Full\nReplaces looking.txt",
      "Right\nBeside looking.txt",
    ]);
    await moveOverWindow(page, 0.85);
    await isAimedAt("right");
    await moveOverWindow(page, 0.15);
    await isAimedAt("left");
    await page.mouse.up();
    await page.getByRole("separator", { name: "Between other.txt and looking.txt" }).waitFor();
    await expect.poll(() => inWindow(page)).toBe("other looking");
    expect(await bar.count()).toBe(0);

    await pickUp(page, inList("third.txt"));
    await bar.waitFor();
    expect(await words()).toEqual([
      "Left\nReplaces other.txt",
      "Full\nReplaces other.txt and looking.txt",
      "Right\nReplaces looking.txt",
    ]);
    await whenStill(page);
    const left = (await bar.locator('[data-part="left"]').boundingBox())!;
    await moveMouse(page, left.x + 40, left.y + left.height / 2, { steps: 6 });
    await isAimedAt("left");
    await page.mouse.up();
    await expect.poll(() => inWindow(page)).toBe("third looking");
    await sheetIn(page, "other.txt").waitFor({ state: "detached" });

    await pickUp(page, inList("other.txt"));
    await moveOverWindow(page, 0.5);
    await isAimedAt("full");
    await page.mouse.up();
    await expect.poll(() => inWindow(page)).toBe("other");
  });
});

it.concurrent("puts a file dragged from the list in the stash, open or not, and leaves it be over the list", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const inList = (name: string): Locator => page.getByRole("treeitem", { name });
    const desk = (await page.locator("[data-desk]").boundingBox())!;
    await pickUp(page, inList("other.txt"));
    await moveOverWindow(page, 0.5);
    await moveMouse(page, desk.x + desk.width / 2, desk.y + 20, { steps: 6 });
    await page.locator(".stash-edge[data-hit]").waitFor();
    await page.mouse.up();
    await page.getByRole("button", { name: "Stash 1" }).waitFor();
    expect(await inWindow(page)).toBe("looking");
    expect(await stashIsOpen(page)).toBe(false);

    await pickUp(page, inList("looking.txt"));
    expect(await page.getByText("Drop here to close it").count()).toBe(0);
    await page.mouse.up();
    await whenStill(page);
    expect(await inWindow(page)).toBe("looking");

    await openStash(page);
    await expect.poll(() => inStash(page)).toBe("other");
    const other = (await sheetIn(page, "other.txt").boundingBox())!;
    await pickUp(page, inList("third.txt"));
    await moveMouse(page, other.x + other.width + 80, other.y + 60, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => inStash(page)).toBe("other third");
    expect(await stashIsOpen(page)).toBe(true);
  });
});

it.concurrent("keeps an empty new file when you ask for another one", async ({ expect }) => {
  await withFolderOpen(async (page) => {
    const newFile = page.getByRole("button", { name: "New file", exact: true });
    const fresh = sheetIn(page, "New file").and(page.locator("[data-shown]"));
    const uriOfFresh = (): Promise<string | null> => fresh.getAttribute("data-sheet");
    const cannotPress = newFile.and(page.locator("[aria-disabled=true]"));

    await newFile.dblclick({ delay: 20 });
    await fresh.locator(":focus").waitFor({ state: "attached" });
    await cannotPress.waitFor();
    const first = await uriOfFresh();

    await newFile.click({ force: true });
    await page.keyboard.press("ControlOrMeta+n");
    await page.keyboard.type("a");
    await fresh.getByText("Unsaved").waitFor();
    expect(await uriOfFresh()).toBe(first);

    await page.keyboard.press("Backspace");
    await cannotPress.waitFor();
    await page.keyboard.type("words");
    await newFile.click();
    await cannotPress.waitFor();
    await page.getByRole("button", { name: "Stash 1" }).waitFor();
    expect(await uriOfFresh()).not.toBe(first);

    await openStash(page);
    await newFile.click();
    await expectStash(page, false);
    await page.getByRole("button", { name: "Stash 1" }).waitFor();
    await fresh.locator(":focus").waitFor({ state: "attached" });
    await page.keyboard.type("x");
    await page.keyboard.press("ControlOrMeta+n");
    await page.getByRole("button", { name: "Stash 2" }).waitFor();
    await fresh.locator(":focus").waitFor({ state: "attached" });
    await cannotPress.waitFor();
  });
});

it.concurrent("dims what has nothing to do in the find bar and the menu of a file", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await page.keyboard.press("ControlOrMeta+f");
    const wanted = page.getByRole("textbox", { name: "Find in this file" });
    const next = page.getByRole("button", { name: "Next", exact: true });
    await wanted.fill("missing");
    await page.getByText("Not found").waitFor();
    expect(await next.isDisabled()).toBe(true);
    await wanted.fill("two");
    await page.getByText("1 of 1").waitFor();
    expect(await next.isDisabled()).toBe(false);
    await page.keyboard.press("Escape");

    const openMenu = async (): Promise<readonly string[]> => {
      await sheetIn(page, "looking.txt").locator("header").click({ button: "right" });
      const menu = page.getByRole("menu");
      await menu.waitFor();
      const dimmed = await menu
        .locator('[role="menuitem"][aria-disabled="true"]')
        .allTextContents();
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      return dimmed;
    };
    expect(await openMenu()).toEqual(["Fill the window", "Close the other saved files"]);

    await sheetIn(page, "looking.txt").locator("header").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show on the right" }).click();
    await expectStash(page, true);
    expect(await openMenu()).toEqual(["Show on the right", "Close the other saved files"]);
    await sheetIn(page, "looking.txt").locator("header").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Fill the window" }).click();
    await expectStash(page, false);

    await pickUp(page, page.getByRole("treeitem", { name: "other.txt" }));
    await moveOverWindow(page, 0.85);
    await page.mouse.up();
    await page.getByRole("separator", { name: "Between looking.txt and other.txt" }).waitFor();
    expect(await openMenu()).toEqual(["Show on the left"]);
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
    const added = sheetIn(page, "New file");
    await added.locator(":focus").waitFor({ state: "attached" });
    await pickUp(page, page.getByRole("treeitem", { name: "other.txt" }));
    await moveOverWindow(page, 0.85);
    await page.mouse.up();
    await page.getByRole("separator", { name: "Between New file and other.txt" }).waitFor();

    await added.locator(".irudd-editor-row").first().click();
    await page.keyboard.type("words");
    await added.getByText("Unsaved").waitFor();
    expect(await added.getByText(/saved/i).allTextContents()).toEqual(["Unsaved"]);
    await page.keyboard.press("ControlOrMeta+s");
    const name = path.basename(nameChosen);
    await page.getByRole("separator", { name: `Between ${name} and other.txt` }).waitFor();
    const named = sheetIn(page, name);
    await named.locator(":focus").waitFor({ state: "attached" });
    await expect.poll(() => fs.readFile(nameChosen, "utf8").catch(() => "")).toBe("words");
    const firstLine = named.locator(".irudd-editor-line-text").first();
    await expect.poll(() => firstLine.textContent()).toBe("words");
    await page.keyboard.type(" more");
    await expect.poll(() => firstLine.textContent()).toBe("words more");
    await fs.rm(nameChosen);
  });
});

it.concurrent("takes a file down from the stash by its name, ready to type in", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    await putInStash(page, "looking.txt", "other.txt");
    await page.keyboard.press("ControlOrMeta+p");
    await page.getByRole("combobox", { name: "File name" }).fill("looking");
    const found = page.getByRole("option", { name: "looking.txt" });
    await found.and(page.locator("[data-highlighted]")).waitFor();
    await page.keyboard.press("Enter");
    await expect.poll(() => inWindow(page)).toBe("looking");
    const looking = sheetIn(page, "looking.txt");
    await looking.locator(":focus").waitFor({ state: "attached" });
    const firstLine = looking.locator(".irudd-editor-line-text").first();
    await expect.poll(() => firstLine.textContent()).toBe("one");
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("zero ");
    await expect.poll(() => firstLine.textContent()).toBe("zero one");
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

it.concurrent("unmounts offscreen stashed sheets and mounts lightweight preview cards without live editors", async ({
  expect,
}) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-stash-virt-"));
  const folder = path.join(root, "folder");
  await fs.mkdir(folder);
  const longPadding = "x".repeat(220);
  const longText = Array.from(
    { length: 120 },
    (_, i) => `line ${i + 1} content ${longPadding}`,
  ).join("\n");
  await fs.writeFile(path.join(folder, "long.txt"), `${longText}\n`);
  await fs.writeFile(path.join(folder, "notes.md"), "# Heading\n\nSome **markdown** prose.\n");
  await fs.writeFile(path.join(folder, "preview-only.md"), "# Preview\n\nInitial text.\n");
  await fs.writeFile(
    path.join(folder, "page.html"),
    `<!doctype html><html><body style="margin:0"><div style="height:2600px">top</div><p id="end">bottom</p></body></html>`,
  );
  await fs.writeFile(path.join(folder, "stay.txt"), "stay here\n");
  const app = await launchHiddenDesktopApp({
    profile: `virt${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
    openFolderPath: folder,
  });
  try {
    app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
    const page = await app.firstWindow();
    await page.waitForSelector(READY_WINDOW_SELECTOR);

    const longSheet = await openFromList(page, "long.txt");
    const host = longSheet.locator(".text-host");
    await longSheet.locator(".irudd-editor-line-text").first().waitFor();
    await host.evaluate((el) => {
      el.scrollTop = 900;
      el.scrollLeft = 260;
    });
    await expect.poll(() => host.evaluate((el) => el.scrollTop)).toBeGreaterThan(800);
    await expect.poll(() => host.evaluate((el) => el.scrollLeft)).toBeGreaterThan(200);
    const scrolledLine = longSheet.locator(".irudd-editor-line-text").nth(2);
    await scrolledLine.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" EDITED");
    await longSheet.getByText("Unsaved").waitFor();
    const expectedScroll = await host.evaluate((el) => ({
      top: el.scrollTop,
      left: el.scrollLeft,
    }));
    const expectedLineText = await longSheet
      .locator(".irudd-editor-row[data-current-line] .irudd-editor-line-text")
      .textContent();
    await longSheet.getByRole("button", { name: "Put in the stash" }).click();
    await page.getByRole("button", { name: "Stash 1" }).waitFor();
    await longSheet.waitFor({ state: "detached" });

    const mdSheet = await openFromList(page, "notes.md");
    await mdSheet.getByRole("radio", { name: "Both" }).click();
    await mdSheet.locator(".irudd-editor-line-text").first().waitFor();
    await mdSheet.locator(".page-text").waitFor();
    await mdSheet.getByRole("button", { name: "Put in the stash" }).click();

    const previewOnlySheet = await openFromList(page, "preview-only.md");
    await previewOnlySheet.locator(".page-text").waitFor();
    await previewOnlySheet.getByRole("button", { name: "Put in the stash" }).click();

    const htmlSheet = await openFromList(page, "page.html");
    const frame = htmlSheet.locator("iframe");
    await frame.waitFor();
    await htmlSheet.frameLocator("iframe").locator("#end").waitFor();
    await frame.evaluate(async (el: HTMLIFrameElement) => {
      const scroll = (): void => {
        el.contentWindow?.postMessage({ kind: "scrollTo", left: 0, top: 700 }, "*");
      };
      const scrolling = setInterval(scroll, 50);
      await new Promise<void>((resolve) => {
        const look = ({ data }: MessageEvent<{ kind?: string; scrollTop?: number }>): void => {
          if (data?.kind === "place" && (data.scrollTop ?? 0) > 600) {
            window.removeEventListener("message", look);
            resolve();
          }
        };
        window.addEventListener("message", look);
        scroll();
      });
      clearInterval(scrolling);
    });
    await htmlSheet.getByRole("button", { name: "Put in the stash" }).click();

    await openFromList(page, "stay.txt");
    await expectStash(page, false);

    await expect.poll(() => page.locator("[data-sheet]:not([data-shown])").count()).toBe(0);
    expect(await page.locator("[data-sheet]").count()).toBe(1);
    expect(await page.locator(".text-host").count()).toBe(1);

    await openStash(page);
    const stashedLong = sheetIn(page, "long.txt");
    const stashedMd = sheetIn(page, "notes.md");
    await stashedLong.locator("canvas").waitFor();
    await stashedMd.locator("canvas").waitFor();
    await stashedLong.getByText("Unsaved").waitFor();
    expect(await stashedLong.getAttribute("data-compact")).toBe("");
    expect(await stashedLong.locator(".text-host").count()).toBe(0);
    expect(await stashedLong.locator(".irudd-editor-row").count()).toBe(0);
    expect(await stashedMd.locator(".text-host").count()).toBe(0);
    expect(await stashedMd.locator(".page-text").count()).toBe(0);

    await page.keyboard.press("Escape");
    await expectStash(page, false);
    await expect.poll(() => page.locator("[data-sheet]:not([data-shown])").count()).toBe(0);

    await openStash(page);
    await stashedLong.click();
    await expectStash(page, false);
    const restoredHost = sheetIn(page, "long.txt").locator(".text-host");
    await sheetIn(page, "long.txt").locator(".irudd-editor-row").first().waitFor();
    await expect
      .poll(() =>
        restoredHost.evaluate(
          (el, target) =>
            Math.max(Math.abs(el.scrollTop - target.top), Math.abs(el.scrollLeft - target.left)),
          expectedScroll,
        ),
      )
      .toBeLessThan(20);
    await sheetIn(page, "long.txt").getByText("Unsaved").waitFor();
    await page.keyboard.type("!");
    await expect
      .poll(() =>
        sheetIn(page, "long.txt")
          .locator(".irudd-editor-row[data-current-line] .irudd-editor-line-text")
          .textContent(),
      )
      .toBe(`${expectedLineText}!`);

    await openStash(page);
    await sheetIn(page, "notes.md").click();
    await expectStash(page, false);
    await sheetIn(page, "notes.md").locator(".irudd-editor-line-text").first().waitFor();
    await sheetIn(page, "notes.md").locator(".page-text").waitFor();

    await openStash(page);
    await sheetIn(page, "preview-only.md").click();
    await expectStash(page, false);
    const restoredPreview = sheetIn(page, "preview-only.md");
    await restoredPreview.getByRole("radio", { name: "Text" }).click();
    const previewRows = restoredPreview.locator(".irudd-editor-row:visible");
    await previewRows.first().waitFor();
    expect(await restoredPreview.locator("canvas:not(.irudd-editor-caret):visible").count()).toBe(
      0,
    );
    await previewRows.first().click();
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    await expect.poll(() => previewRows.first().textContent()).toBe("1# Preview!");

    await openStash(page);
    await sheetIn(page, "page.html").click();
    await expectStash(page, false);
    const restoredHtml = sheetIn(page, "page.html");
    await restoredHtml.frameLocator("iframe").locator("#end").waitFor();
    await expect
      .poll(() =>
        restoredHtml
          .frameLocator("iframe")
          .locator("body")
          .evaluate(() => window.scrollY),
      )
      .toBeGreaterThan(600);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it.concurrent("defers mounting the sheet menu until opened by right-click or keyboard and preserves all actions", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const looking = sheetIn(page, "looking.txt");
    await looking.locator(".irudd-editor-line-text").first().waitFor();
    expect(await page.getByRole("menu").count()).toBe(0);

    await looking.locator("header").click({ button: "right" });
    const menu = page.getByRole("menu");
    await menu.waitFor();
    expect(await menu.getByRole("menuitem").allTextContents()).toEqual([
      "Fill the window",
      "Show on the left",
      "Show on the right",
      "Put in the stash",
      "Close",
      "Close the other saved files",
    ]);

    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });

    await looking.locator("header").dispatchEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });
    await menu.waitFor();
    await menu.getByRole("menuitem", { name: "Put in the stash" }).click();
    await menu.waitFor({ state: "detached" });
    await expect.poll(() => inWindow(page)).toBe("");

    await openStash(page);
    await sheetIn(page, "looking.txt").locator("header").click({ button: "right" });
    await menu.waitFor();
    expect(await menu.getByRole("menuitem").allTextContents()).toEqual([
      "Fill the window",
      "Show on the left",
      "Show on the right",
      "Close",
      "Close the other saved files",
    ]);
    await menu.getByRole("menuitem", { name: "Fill the window" }).click();
    await expectStash(page, false);
    await expect.poll(() => inWindow(page)).toBe("looking");

    await putInStash(page, "other.txt", "third.txt");
    await page.keyboard.press("Escape");
    await expectStash(page, false);
    const activeLooking = await openFromList(page, "looking.txt");
    await activeLooking.locator("header").click({ button: "right" });
    await menu.waitFor();
    await menu.getByRole("menuitem", { name: "Close the other saved files" }).click();
    await menu.waitFor({ state: "detached" });
    await expect.poll(() => inWindow(page)).toBe("looking");
    await page.getByRole("button", { name: "Stash 0" }).waitFor();
  });
});

it.concurrent("moves focus into the deferred sheet menu for keyboard navigation after both keyboard and pointer opening", async ({
  expect,
}) => {
  await withFolderOpen(async (page) => {
    const looking = sheetIn(page, "looking.txt");
    const firstLine = looking.locator(".irudd-editor-line-text").first();
    await firstLine.click();
    await expect.poll(() => firstLine.textContent()).toBe("one");

    await looking.locator("header").dispatchEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.textContent))
      .toBe("Fill the window");
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.textContent))
      .toBe("Show on the left");
    await page.keyboard.press("Enter");
    await menu.waitFor({ state: "detached" });
    await expectStash(page, true);
    await expect.poll(() => firstLine.textContent()).toBe("one");
    await page.keyboard.press("Escape");
    await expectStash(page, false);

    await firstLine.click();
    await looking.locator("header").click({ button: "right" });
    await menu.waitFor();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("role")))
      .toBe("menu");
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.textContent))
      .toBe("Fill the window");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.textContent))
      .toBe("Put in the stash");
    await page.keyboard.press("Enter");
    await menu.waitFor({ state: "detached" });
    await expect.poll(() => inWindow(page)).toBe("");
    await openStash(page);
    await expect.poll(() => inStash(page)).toBe("looking");
    await sheetIn(page, "looking.txt").click();
    await expectStash(page, false);
    await expect.poll(() => firstLine.textContent()).toBe("one");
  });
});

it.concurrent("reveals column 1 horizontally instead of clobbering it with saved scrollLeft when jumping back to a stashed file", async ({
  expect,
}) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-horizontal-reveal-"));
  const folder = path.join(root, "folder");
  await fs.mkdir(folder);
  const wideLine = `COLUMN_ONE_MARKER ${"w".repeat(450)} END_MARKER`;
  await fs.writeFile(
    path.join(folder, "wide.txt"),
    `${wideLine}\n${Array.from({ length: 40 }, (_, index) => `line ${index + 2} ${"x".repeat(450)}`).join("\n")}\n`,
  );
  await fs.writeFile(path.join(folder, "other.txt"), "plain\n");
  const app = await launchHiddenDesktopApp({
    profile: `hrev${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
    openFolderPath: folder,
  });
  try {
    app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
    const page = await app.firstWindow();
    await page.waitForSelector(READY_WINDOW_SELECTOR);

    const wide = await openFromList(page, "wide.txt");
    const host = wide.locator(".text-host");
    await wide.locator(".irudd-editor-line-text").first().click();
    await page.keyboard.press("End");
    await expect.poll(() => host.evaluate((el) => el.scrollLeft)).toBeGreaterThan(400);

    await wide.getByRole("button", { name: "Put in the stash" }).click();
    await expectStash(page, false);
    await openFromList(page, "other.txt");

    await page.keyboard.press("ControlOrMeta+Shift+F");
    const search = page.getByRole("combobox", { name: "Text to find" });
    await search.fill("COLUMN_ONE_MARKER");
    await page
      .getByRole("option", { name: /COLUMN_ONE_MARKER/ })
      .and(page.locator("[data-highlighted]"))
      .waitFor();
    await page.keyboard.press("Enter");

    const restoredWide = sheetIn(page, "wide.txt");
    const restoredHost = restoredWide.locator(".text-host");
    await restoredWide.locator(".irudd-editor-row").first().waitFor();
    await expect.poll(() => restoredHost.evaluate((el) => el.scrollLeft)).toBe(0);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it.concurrent("lazy-loads deferred views and non-Latin or reading font subsets on demand", async ({
  expect,
}) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-lazy-views-"));
  const folder = path.join(root, "folder");
  await fs.mkdir(folder);
  const codeFile = path.join(folder, "code.ts");
  await fs.writeFile(codeFile, 'export const value = "œ ı †";\n');
  await fs.writeFile(path.join(folder, "data.bin"), Buffer.from([0, 1, 2, 3, 255]));
  await fs.writeFile(path.join(folder, "notes.md"), "# Reading\n\nSome *italic* prose.\n");
  await fs.writeFile(path.join(folder, "cyrillic.txt"), "Привет мир\n");
  const app = await launchHiddenDesktopApp({
    profile: `lazy${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
    openFolderPath: folder,
    openFilePath: codeFile,
  });
  try {
    app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
    const page = await app.firstWindow();
    await page.waitForSelector(READY_WINDOW_SELECTOR);

    const loadedFonts = () =>
      page.evaluate(() =>
        [...document.fonts]
          .filter((font) => font.status === "loaded")
          .map((font) => ({ family: font.family, unicodeRange: font.unicodeRange })),
      );

    await sheetIn(page, "code.ts").locator(".irudd-editor-line-text").first().waitFor();
    await expect
      .poll(async () => (await loadedFonts()).map((font) => font.family).toSorted())
      .toEqual(["Archivo Variable", "JetBrains Mono Variable"]);

    const binarySheet = await openFromList(page, "data.bin");
    const notText = binarySheet.locator(".not-text");
    await notText.waitFor();
    expect(await notText.evaluate((el) => getComputedStyle(el).fontFamily)).toContain(
      "Archivo Variable",
    );
    expect((await loadedFonts()).some((font) => font.family === "Literata Variable")).toBe(false);

    await page.getByRole("button", { name: "Drawer" }).click();
    const drawer = page.getByRole("dialog", { name: "Drawer" });
    await drawer.waitFor();
    await drawer.getByRole("tab", { name: "Settings" }).click();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Go to a file" }).click();
    const finderInput = page.getByRole("combobox", { name: "File name" });
    await finderInput.fill("notes.md");
    await page.getByRole("option", { name: /notes\.md/ }).click();
    const notesSheet = sheetIn(page, "notes.md");
    await notesSheet.getByRole("heading", { name: "Reading" }).waitFor();
    await expect
      .poll(async () => (await loadedFonts()).some((font) => font.family === "Literata Variable"))
      .toBe(true);

    await openFromList(page, "cyrillic.txt");
    await sheetIn(page, "cyrillic.txt").locator(".irudd-editor-line-text").first().waitFor();
    await expect
      .poll(async () =>
        (await loadedFonts()).some(
          (font) =>
            font.family === "JetBrains Mono Variable" && font.unicodeRange.includes("U+400-45F"),
        ),
      )
      .toBe(true);

    const folderButton = page.getByTitle(/folder$/);
    await folderButton.click();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    const buttonBox = (await folderButton.boundingBox())!;
    await page.mouse.move(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(buttonBox.x + buttonBox.width + 80, buttonBox.y + 80);
    await page.mouse.up();
    await menu.waitFor({ state: "detached" });

    await folderButton.focus();
    await page.keyboard.press("Enter");
    await menu.waitFor();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.textContent))
      .toBe("Open folder");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });

    await folderButton.focus();
    await page.keyboard.press("ArrowUp");
    await menu.waitFor();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.textContent))
      .toBe("Open file");
    await folderButton.click();
    await menu.waitFor({ state: "detached" });
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
