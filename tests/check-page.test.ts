import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { checkPage, describeFindings, type Finding } from "../tools/check-page.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";
import { resizeWindow } from "../tools/window-signals.ts";

const NARROWEST_WINDOW = { width: 480, height: 600 };

let root: string;
let app: ElectronApplication;
let page: Page;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-check-"));
  const folder = path.join(root, "notes");
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, "plan.md"), "# Plan\n\nOne thing at a time.\n");
  app = await launchHiddenDesktopApp({
    profile: `check${process.pid}`,
    stateDir: path.join(root, "state"),
    openFolderPath: folder,
    openFilePath: path.join(folder, "plan.md"),
  });
  page = await app.firstWindow();
  await page.waitForSelector(READY_WINDOW_SELECTOR);
  await page.getByRole("treeitem", { name: "plan.md" }).waitFor();
  await page.getByRole("button", { name: "Close plan.md" }).waitFor();
});

afterAll(async () => {
  await app.close();
  await fs.rm(root, { recursive: true, force: true });
});

function failuresIn(findings: readonly Finding[]): readonly string[] {
  return findings.filter(({ isFailure }) => isFailure).map(({ kind }) => kind);
}

async function failuresWith(html: string): Promise<readonly string[]> {
  await page.evaluate((added) => {
    const place = document.createElement("div");
    place.id = "added";
    place.innerHTML = added;
    place.querySelectorAll<HTMLElement>("[data-css]").forEach((element) => {
      element.style.cssText = element.dataset["css"]!;
    });
    document.body.append(place);
  }, html);
  const failures = failuresIn(await checkPage(page, []));
  await page.evaluate(() => document.querySelector("#added")!.remove());
  return failures;
}

describe("checking the page for mistakes", () => {
  it("finds none in the smallest window with the file list open", async () => {
    await resizeWindow(app, page, NARROWEST_WINDOW);

    const findings = await checkPage(page, []);

    expect(describeFindings(findings)).toContain("No mistakes found.");
    await page.getByRole("button", { name: "Close plan.md" }).click({ trial: true });
  });

  it("finds a control that is partly or wholly outside the window", async () => {
    const at = (left: number): string =>
      `<button data-css="position:fixed;top:200px;left:${left}px;z-index:9;width:60px;height:30px">Go</button>`;

    expect(await failuresWith(at(450))).toEqual(["cut-off-control"]);
    expect(await failuresWith(at(700))).toEqual(["unreachable-control"]);
  });

  it("finds words on top of other words, but not a solid box on top of words", async () => {
    const words = (background: string): string =>
      ["#fff", background]
        .map(
          (color) =>
            `<p data-css="position:fixed;top:300px;left:220px;z-index:9;background:${color}">Two lines</p>`,
        )
        .join("");

    expect(await failuresWith(words("transparent"))).toEqual(["overlapping-words"]);
    expect(await failuresWith(words("#fff"))).toEqual([]);
  });

  it("finds two gold buttons and reports console errors", async () => {
    const gold = (top: number): string =>
      `<button class="key go" data-css="position:fixed;top:${top}px;left:300px;z-index:9">Go</button>`;

    expect(await failuresWith(gold(300) + gold(400))).toEqual(["several-main-buttons"]);
    expect(failuresIn(await checkPage(page, ["It broke"]))).toEqual(["console-error"]);
  });
});
