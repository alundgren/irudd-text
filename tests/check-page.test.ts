import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { resolveLocalIpcEndpoint } from "../packages/authority/src/index.ts";
import { connectAgent } from "../simulation/fakes/agent-in-t3-code.ts";
import { installFakeT3Code } from "../simulation/fakes/fake-t3-code.ts";
import { checkPage, describeFindings, type Finding } from "../tools/check-page.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";
import { resizeWindow } from "../tools/window-signals.ts";

let root: string;
let app: ElectronApplication;
let page: Page;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-check-"));
  const folder = path.join(root, "quarterly-invoices-archive-2026-final");
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, "plan.md"), "# Plan\n\nOne thing at a time.\n");
  const endpoint = resolveLocalIpcEndpoint({
    profile: `check${process.pid}`,
    stateDir: path.join(root, "state"),
  });
  app = await launchHiddenDesktopApp({
    profile: endpoint.profile,
    stateDir: endpoint.stateDir,
    openFolderPath: folder,
    openFilePath: path.join(folder, "plan.md"),
  });
  page = await app.firstWindow();
  await page.waitForSelector(READY_WINDOW_SELECTOR);
  await page.getByRole("treeitem", { name: "plan.md" }).waitFor();
  await page.getByRole("button", { name: "Close plan.md" }).waitFor();
  const t3 = await installFakeT3Code(root);
  await connectAgent(endpoint, "claude-code", t3.chat("chat-1"), folder);
  await page.getByRole("button", { name: "Write to the agent" }).waitFor();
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
  it("finds none at any window width, with long names and the file list open", async () => {
    for (const width of [1280, 901, 761, 601, 480]) {
      await resizeWindow(app, page, { width, height: 600 });
      const findings = await checkPage(page, []);
      expect(`${width}: ${describeFindings(findings)}`).toContain("No mistakes found.");
    }
    await page.getByRole("button", { name: "Close plan.md" }).click({ trial: true });
  });

  it("folds the marking tools into one menu in the smallest window", async () => {
    await resizeWindow(app, page, { width: 480, height: 600 });

    await page.getByRole("button", { name: "Tool: Read and type" }).click();
    await page.getByRole("menuitemradio", { name: "Mark a box" }).click();

    await page.getByRole("button", { name: "Tool: Mark a box" }).waitFor();
    await page.waitForSelector('[data-desk][data-tool="box"]');
  });

  it("finds a control that is partly or wholly outside the window", async () => {
    const at = (left: number): string =>
      `<button data-css="position:fixed;top:200px;left:${left}px;z-index:9;width:60px;height:30px">Go</button>`;

    expect(await failuresWith(at(450))).toEqual(["cut-off-control"]);
    expect(await failuresWith(at(700))).toEqual(["unreachable-control"]);
  });

  it("finds a control that is only partly covered", async () => {
    const box = (left: number, layer: number, tag: string): string =>
      `<${tag} data-css="position:fixed;top:250px;left:${left}px;z-index:${layer};width:80px;height:30px;background:#fff"></${tag}>`;

    expect(await failuresWith(box(300, 9, "button") + box(360, 10, "div"))).toEqual([
      "covered-control",
    ]);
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
    expect(await failuresWith(words("color-mix(in srgb, red 40%, transparent)"))).toEqual([
      "overlapping-words",
    ]);
    expect(await failuresWith(words("#fff"))).toEqual([]);
  });

  it("finds two gold buttons and reports console errors", async () => {
    const gold = (top: number): string =>
      `<button class="key go" data-css="position:fixed;top:${top}px;left:300px;z-index:9">Go</button>`;

    expect(await failuresWith(gold(300) + gold(400))).toEqual(["several-main-buttons"]);
    expect(failuresIn(await checkPage(page, ["It broke"]))).toEqual(["console-error"]);
  });
});
