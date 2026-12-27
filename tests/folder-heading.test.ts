import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { cutNameToFit, cutPathToFit } from "../apps/desktop/src/renderer/files/cut-to-fit.ts";
import { NARROWEST_FILES, WIDEST_FILES } from "../apps/desktop/src/renderer/files/files-width.ts";
import { pathFromHome } from "../apps/desktop/src/renderer/shared/file-names.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const upTo =
  (length: number) =>
  (text: string): boolean =>
    text.length <= length;

describe("cutting the open folder's name and path", () => {
  it("cuts a name in the middle, and only when it has to", () => {
    expect(cutNameToFit("report-one-v2", upTo(13))).toBe("report-one-v2");
    expect(cutNameToFit("report-one-v2", upTo(9))).toBe("repo…e-v2");
    expect(cutNameToFit("report-one-v2", upTo(0))).toBe("r…2");
  });

  it("never cuts through a character made of several code points", () => {
    const family = "👨‍👩‍👧‍👦";
    expect(cutNameToFit(`${family}abc${family}`, () => false)).toBe(`${family}…${family}`);
  });

  it("takes whole folders out of a path before it touches the last one", () => {
    const place = "~/.t3/worktrees/playground";
    expect(cutPathToFit(place, upTo(26))).toBe(place);
    expect(cutPathToFit(place, upTo(25))).toBe("~/.t3/…/playground");
    expect(cutPathToFit(place, upTo(17))).toBe("~/…/playground");
    expect(cutPathToFit(place, upTo(12))).toBe("…/playground");
    expect(cutPathToFit(place, upTo(9))).toBe("…/pla…und");
    expect(cutPathToFit("~/playground", upTo(9))).toBe("~/pla…und");
    expect(cutPathToFit("C:\\work\\long\\playground", upTo(18))).toBe("C:\\…\\playground");
    expect(cutPathToFit("/", upTo(1))).toBe("/");
  });

  it("writes the home folder as ~ and leaves its neighbours alone", () => {
    expect(pathFromHome("/Users/ann/repos", "/Users/ann")).toBe("~/repos");
    expect(pathFromHome("/Users/ann", "/Users/ann")).toBe("~");
    expect(pathFromHome("/Users/anna/repos", "/Users/ann")).toBe("/Users/anna/repos");
    expect(pathFromHome("C:\\Users\\ann\\repos", "C:\\Users\\ann")).toBe("~\\repos");
  });
});

it("shows the open folder above the tree, whole or cut to fit at every width", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-heading-")));
  const name = "t3-3ff01c12-bd9d283a34946b63";
  const folder = path.join(root, "worktrees", "a-project-with-quite-a-long-name", name);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, "notes.txt"), "notes\n");
  const app = await launchHiddenDesktopApp({
    profile: `heading${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
    openFolderPath: folder,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector(READY_WINDOW_SELECTOR);
    const heading = page.getByRole("heading", { name, exact: true });
    await heading.waitFor();
    expect(await page.locator(".folder-heading").getAttribute("title")).toBe(folder);

    const overflowing = await page.locator(".files-panel").evaluate(
      async (panel, { narrowest, widest }) => {
        const nextFrame = (): Promise<unknown> => new Promise(requestAnimationFrame);
        const lines = [...panel.querySelectorAll(".folder-heading > :is(h2, p)")];
        const problems: string[] = [];
        for (let width = narrowest; width <= widest; width += 3) {
          (panel as HTMLElement).style.width = `${width}px`;
          await nextFrame();
          await nextFrame();
          for (const line of lines) {
            const words = document.createRange();
            words.selectNodeContents(line);
            const isTooWide =
              words.getBoundingClientRect().width > line.getBoundingClientRect().width + 1;
            if (isTooWide || !line.textContent) {
              problems.push(`${width}: ${line.textContent}`);
            }
          }
        }
        return problems;
      },
      { narrowest: NARROWEST_FILES, widest: WIDEST_FILES },
    );
    expect(overflowing).toEqual([]);
    expect(await heading.textContent()).toBe(name);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
