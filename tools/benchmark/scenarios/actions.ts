import path from "node:path";
import type { Page } from "@playwright/test";
import {
  MOD_KEY,
  collectKeystrokeProbe,
  installKeystrokeProbe,
  launchBenchmarkApp,
  measureFrameLateness,
  typeBurst,
  waitForCondition,
  waitForPaint,
} from "../app-session.ts";
import { SEARCH_NEEDLE, type BenchmarkFixtures } from "../fixtures.ts";
import { scoreCategory, summarizeSamples } from "../score.ts";
import type { CategoryScore, MetricId, MetricMeasurement } from "../types.contract.ts";

export interface ActionsScenarioOptions {
  readonly fixtures: BenchmarkFixtures;
  readonly quick: boolean;
}

function metricFromSamples(
  id: MetricId,
  samples: readonly number[],
  details?: Readonly<Record<string, unknown>>,
): MetricMeasurement {
  const distribution = summarizeSamples(samples);
  return {
    id,
    value: distribution.p50,
    distribution,
    samples,
    details,
  };
}

async function clickFirstEditorLine(page: Page, sheetName: string): Promise<void> {
  const sheet = page.getByRole("region", { name: sheetName, exact: true });
  await sheet.waitFor();
  const line = sheet.locator(".irudd-editor-line-text").first();
  await line.waitFor();
  await line.click({ position: { x: 12, y: 8 } });
  await waitForPaint(page);
}

async function measureTypingInActiveEditor(
  page: Page,
  count: number,
  options: { readonly trackMarkdownPreview?: boolean | undefined } = {},
): Promise<{
  readonly keyLatencies: readonly number[];
  readonly previewLatencies: readonly number[];
}> {
  await typeBurst(page, 6, { intervalMs: 15 });
  await waitForPaint(page);
  await installKeystrokeProbe(page, options);
  await typeBurst(page, count, { intervalMs: 18 });
  await waitForPaint(page);
  if (options.trackMarkdownPreview) {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return collectKeystrokeProbe(page);
}

async function measureWheelScroll(
  page: Page,
  sheetName: string,
  steps: number,
  axis: "vertical" | "horizontal",
): Promise<readonly number[]> {
  const host = page.getByRole("region", { name: sheetName, exact: true }).locator(".text-host");
  const box = await host.boundingBox();
  if (!box) {
    throw new Error(`Could not find text host bounds for ${sheetName}.`);
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const half = Math.floor(steps / 2);
  return measureFrameLateness(page, async () => {
    for (let index = 0; index < steps; index++) {
      const sign = index < half ? 1 : -1;
      const deltaX = axis === "horizontal" ? sign * 180 : 0;
      const deltaY = axis === "vertical" ? sign * 220 : 0;
      await page.mouse.wheel(deltaX, deltaY);
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  });
}

async function measureSingleFileActions(
  fixtures: BenchmarkFixtures,
  quick: boolean,
): Promise<MetricMeasurement[]> {
  const session = await launchBenchmarkApp({
    openFilePath: fixtures.codeFilePath,
    waitForFirstLine: true,
  });
  try {
    const { page, client } = session;
    const keyCount = quick ? 50 : 120;
    const mdKeyCount = quick ? 35 : 80;

    await clickFirstEditorLine(page, path.basename(fixtures.codeFilePath));
    const codeTyping = await measureTypingInActiveEditor(page, keyCount);

    const verticalScroll = await measureWheelScroll(
      page,
      path.basename(fixtures.codeFilePath),
      quick ? 30 : 60,
      "vertical",
    );

    await client.call("openFile", {
      path: fixtures.largeFilePath,
      line: 80_000,
      column: 10,
      activate: true,
    });
    await clickFirstEditorLine(page, path.basename(fixtures.largeFilePath));
    const largeTyping = await measureTypingInActiveEditor(page, keyCount);

    await client.call("openFile", {
      path: fixtures.markdownFilePath,
      activate: true,
    });
    const mdName = path.basename(fixtures.markdownFilePath);
    const mdSheet = page.getByRole("region", { name: mdName, exact: true });
    await mdSheet.waitFor();
    await mdSheet.getByRole("radio", { name: "Both" }).click();
    await mdSheet.locator(".page-text").waitFor();
    await clickFirstEditorLine(page, mdName);
    await page.keyboard.press("End");
    const mdTyping = await measureTypingInActiveEditor(page, mdKeyCount, {
      trackMarkdownPreview: true,
    });

    await client.call("openFile", {
      path: fixtures.longLineFilePath,
      activate: true,
    });
    await clickFirstEditorLine(page, path.basename(fixtures.longLineFilePath));
    const horizontalScroll = await measureWheelScroll(
      page,
      path.basename(fixtures.longLineFilePath),
      quick ? 20 : 40,
      "horizontal",
    );

    const previewMetric: MetricMeasurement =
      mdTyping.previewLatencies.length > 0
        ? metricFromSamples("typingMarkdownPreviewMs", mdTyping.previewLatencies, {
            observedPreviewMutations: mdTyping.previewLatencies.length,
          })
        : {
            id: "typingMarkdownPreviewMs",
            value: Number.NaN,
            failed: true,
            error: "No Markdown preview DOM mutations observed while typing in Both mode.",
            details: { observedPreviewMutations: 0 },
          };
    return [
      metricFromSamples("typingCodeMs", codeTyping.keyLatencies),
      metricFromSamples("typingLargeMs", largeTyping.keyLatencies),
      metricFromSamples("typingMarkdownKeyMs", mdTyping.keyLatencies),
      previewMetric,
      metricFromSamples("scrollVerticalLateMs", verticalScroll),
      metricFromSamples("scrollHorizontalLateMs", horizontalScroll),
    ];
  } finally {
    await session.close();
  }
}

async function measureFileTreeActions(page: Page, expandCount: number): Promise<readonly number[]> {
  const samples: number[] = [];
  for (let index = 0; index < expandCount; index++) {
    const dirName = `dir-${String(index).padStart(3, "0")}`;
    const item = page.getByRole("treeitem", { name: dirName, exact: true });
    await item.waitFor();
    const startedAt = performance.now();
    await item.click();
    await waitForCondition(async () => (await item.getAttribute("aria-expanded")) === "true");
    await waitForPaint(page);
    samples.push(performance.now() - startedAt);
    await item.click();
    await waitForCondition(async () => (await item.getAttribute("aria-expanded")) === "false");
    await waitForPaint(page);
  }
  const firstDir = page.getByRole("treeitem", { name: "dir-000", exact: true });
  await firstDir.click();
  await waitForCondition(async () => (await firstDir.getAttribute("aria-expanded")) === "true");
  await waitForPaint(page);
  const navSteps = Math.min(12, expandCount);
  for (let index = 0; index < navSteps; index++) {
    const startedAt = performance.now();
    await page.keyboard.press("ArrowDown");
    await waitForPaint(page);
    samples.push(performance.now() - startedAt);
  }
  return samples;
}

async function measureFileSwitching(page: Page, switchCount: number): Promise<readonly number[]> {
  const firstDir = page.getByRole("treeitem", { name: "dir-000", exact: true });
  if ((await firstDir.getAttribute("aria-expanded")) !== "true") {
    await firstDir.click();
    await waitForCondition(async () => (await firstDir.getAttribute("aria-expanded")) === "true");
    await waitForPaint(page);
  }
  const fileNames = await page.locator('[role="treeitem"]:not([aria-expanded])').allTextContents();
  const targets = fileNames
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
    .slice(0, switchCount);
  const samples: number[] = [];
  for (const fileName of targets) {
    const fileItem = page.getByRole("treeitem", { name: fileName, exact: true }).first();
    await fileItem.waitFor();
    const startedAt = performance.now();
    await fileItem.click();
    const sheet = page.getByRole("region", { name: fileName, exact: true });
    await sheet.locator(".irudd-editor-line-text, .page-text").first().waitFor();
    await waitForPaint(page);
    samples.push(performance.now() - startedAt);
  }
  return samples;
}

async function measureQuickOpen(page: Page, queryCount: number): Promise<readonly number[]> {
  const queries = [
    "000-00",
    "010-05",
    "025-12",
    "040-04",
    "055-20",
    "070-09",
    "085-15",
    "099-49",
    "015-03",
    "060-11",
  ].slice(0, queryCount);
  const samples: number[] = [];
  for (const query of queries) {
    await page.keyboard.press(`${MOD_KEY}+p`);
    const input = page.getByRole("combobox", { name: "File name" });
    await input.waitFor();
    const startedAt = performance.now();
    await input.fill(query);
    await page.getByRole("option").first().waitFor();
    await waitForPaint(page);
    samples.push(performance.now() - startedAt);
    await page.keyboard.press("Escape");
    await input.waitFor({ state: "detached" });
  }
  return samples;
}

async function measureFolderSearch(page: Page, queryCount: number): Promise<readonly number[]> {
  const queries = [
    SEARCH_NEEDLE,
    "BENCH_TOKEN_010_00",
    "BENCH_TOKEN_045_12",
    "BENCH_TOKEN_080_25",
    "NEEDLE_ALPHA_100",
    "NEEDLE_ALPHA_250",
  ].slice(0, queryCount);
  const samples: number[] = [];
  for (const query of queries) {
    await page.keyboard.press(`${MOD_KEY}+Shift+f`);
    const input = page.getByRole("combobox", { name: "Text to find" });
    await input.waitFor();
    const startedAt = performance.now();
    await input.fill(query);
    await page.getByRole("option").first().waitFor();
    await waitForPaint(page);
    samples.push(performance.now() - startedAt);
    await page.keyboard.press("Escape");
    await input.waitFor({ state: "detached" });
  }
  return samples;
}

async function measureStashActions(
  page: Page,
  stashedNames: readonly string[],
  cycles: number,
): Promise<{
  readonly actionSamples: readonly number[];
  readonly animationLateness: readonly number[];
}> {
  const actionSamples: number[] = [];
  const animationLateness: number[] = [];

  for (let cycle = 0; cycle < cycles; cycle++) {
    const openFrames = await measureFrameLateness(page, async () => {
      const startedAt = performance.now();
      await page.keyboard.press(`${MOD_KEY}+9`);
      await page.waitForSelector("[data-desk][data-stash-open]");
      await waitForPaint(page);
      actionSamples.push(performance.now() - startedAt);
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    animationLateness.push(...openFrames);

    const targetName = stashedNames[cycle % stashedNames.length]!;
    const searchInput = page.getByRole("textbox", { name: "Find in the stash" });
    const filterStart = performance.now();
    await searchInput.fill(targetName.slice(0, 10));
    await waitForPaint(page);
    actionSamples.push(performance.now() - filterStart);

    await searchInput.fill("");
    await waitForPaint(page);

    const closeFrames = await measureFrameLateness(page, async () => {
      const takeStart = performance.now();
      await page
        .getByRole("region", { name: targetName, exact: true })
        .getByRole("heading", { name: targetName })
        .click();
      await page.waitForSelector("[data-desk]:not([data-stash-open])");
      await waitForPaint(page);
      actionSamples.push(performance.now() - takeStart);
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    animationLateness.push(...closeFrames);

    const putAwayStart = performance.now();
    await page
      .getByRole("region", { name: targetName, exact: true })
      .getByRole("button", { name: "Put in the stash" })
      .click();
    await waitForPaint(page);
    actionSamples.push(performance.now() - putAwayStart);
  }
  return { actionSamples, animationLateness };
}

async function measureSplitAndWindowResize(
  session: Awaited<ReturnType<typeof launchBenchmarkApp>>,
  leftName: string,
  rightName: string,
  quick: boolean,
): Promise<readonly number[]> {
  const { page, app } = session;
  await page.keyboard.press(`${MOD_KEY}+9`);
  await page.waitForSelector("[data-desk][data-stash-open]");
  await page
    .getByRole("region", { name: leftName, exact: true })
    .getByRole("heading", { name: leftName })
    .click();
  await page.waitForSelector("[data-desk]:not([data-stash-open])");
  await new Promise((resolve) => setTimeout(resolve, 350));

  await page.keyboard.press(`${MOD_KEY}+9`);
  await page.waitForSelector("[data-desk][data-stash-open]");
  await new Promise((resolve) => setTimeout(resolve, 550));
  await page
    .getByRole("region", { name: rightName, exact: true })
    .locator("header")
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Show on the right" }).click();
  const separator = page.locator('[role="separator"]').first();
  await separator.waitFor();
  await new Promise((resolve) => setTimeout(resolve, 350));

  const sepBox = await separator.boundingBox();
  if (!sepBox) {
    throw new Error("Split separator has no bounding box.");
  }
  const splitSteps = quick ? 20 : 40;
  const splitFrames = await measureFrameLateness(page, async () => {
    const startX = sepBox.x + sepBox.width / 2;
    const centerY = sepBox.y + sepBox.height / 2;
    await page.mouse.move(startX, centerY);
    await page.mouse.down();
    for (let step = 1; step <= splitSteps; step++) {
      const offset = Math.sin((step / splitSteps) * Math.PI * 2) * 140;
      await page.mouse.move(startX + offset, centerY);
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    await page.mouse.up();
  });

  const resizeSteps = quick ? 10 : 20;
  const windowFrames = await measureFrameLateness(page, async () => {
    for (let step = 0; step < resizeSteps; step++) {
      const delta = (step % 2 === 0 ? 1 : -1) * (40 + (step % 5) * 20);
      await app.evaluate(({ BrowserWindow }, width) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) {
          const bounds = win.getBounds();
          win.setBounds({ ...bounds, width });
        }
      }, 1_160 + delta);
      await new Promise((resolve) => setTimeout(resolve, 24));
    }
  });

  return [...splitFrames, ...windowFrames];
}

async function measureWorkspaceActions(
  fixtures: BenchmarkFixtures,
  quick: boolean,
): Promise<MetricMeasurement[]> {
  const session = await launchBenchmarkApp({
    openFolderPath: fixtures.treeRootPath,
  });
  try {
    const { page, client } = session;
    const treeSamples = await measureFileTreeActions(page, quick ? 8 : 15);
    const switchSamples = await measureFileSwitching(page, quick ? 6 : 12);
    const quickOpenSamples = await measureQuickOpen(page, quick ? 5 : 10);
    const folderSearchSamples = await measureFolderSearch(page, quick ? 3 : 6);

    const stashFiles = fixtures.workspaceFiles.slice(0, 6);
    for (const filePath of stashFiles) {
      await client.call("openFile", { path: filePath, activate: true });
      const name = path.basename(filePath);
      const sheet = page.getByRole("region", { name, exact: true });
      await sheet.waitFor();
      await sheet.getByRole("button", { name: "Put in the stash" }).click();
      await waitForPaint(page);
    }
    const stashNames = stashFiles.map((filePath) => path.basename(filePath));
    const stash = await measureStashActions(page, stashNames, quick ? 2 : 3);
    const resizeFrames = await measureSplitAndWindowResize(
      session,
      stashNames[0]!,
      stashNames[1]!,
      quick,
    );

    return [
      metricFromSamples("fileTreeMs", treeSamples),
      metricFromSamples("switchFileMs", switchSamples),
      metricFromSamples("quickOpenMs", quickOpenSamples),
      metricFromSamples("folderSearchMs", folderSearchSamples),
      metricFromSamples("stashActionMs", stash.actionSamples),
      metricFromSamples("stashAnimationLateMs", stash.animationLateness),
      metricFromSamples("resizeLateMs", resizeFrames),
    ];
  } finally {
    await session.close();
  }
}

export async function runActionsScenario(options: ActionsScenarioOptions): Promise<CategoryScore> {
  const startedAt = performance.now();
  const singleFileMetrics = await measureSingleFileActions(options.fixtures, options.quick);
  const workspaceMetrics = await measureWorkspaceActions(options.fixtures, options.quick);
  return scoreCategory(
    "actions",
    performance.now() - startedAt,
    [...singleFileMetrics, ...workspaceMetrics],
    {},
  );
}
