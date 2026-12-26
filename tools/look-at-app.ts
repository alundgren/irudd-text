import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { checkPage, describeFindings, watchPageErrors } from "./check-page.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "./hidden-desktop-app.ts";
import { LOOK_USAGE, parseLookOptions, type LookStep } from "./look-at-app-options.ts";
import { resizeWindow, whenStill } from "./window-signals.ts";

const DRAG_STEPS = 12;

async function clickByName(page: Page, name: string): Promise<void> {
  const roles = ["button", "radio", "tab", "menuitem", "option", "treeitem", "switch"] as const;
  const [first, ...others] = roles.map((role) => page.getByRole(role, { name, exact: true }));
  const control = others.reduce((all, next) => all.or(next), first!);
  await control.first().click();
}

async function runStep(page: Page, step: LookStep): Promise<void> {
  if (step.kind === "click") {
    await page.mouse.click(step.x, step.y);
  } else if (step.kind === "choose") {
    await clickByName(page, step.name);
  } else if (step.kind === "drag") {
    await page.mouse.move(step.fromX, step.fromY);
    await page.mouse.down();
    await page.mouse.move(step.toX, step.toY, { steps: DRAG_STEPS });
    await page.mouse.up();
  } else if (step.kind === "type") {
    await page.keyboard.type(step.text);
  } else if (step.kind === "press") {
    await page.keyboard.press(step.keys);
  } else {
    await page.waitForTimeout(step.milliseconds);
  }
}

function waitForNextPaint(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function copyIntoScratchFolder(sourcePath: string, scratchFolder: string): Promise<string> {
  const copyPath = path.join(scratchFolder, path.basename(sourcePath));
  await fs.copyFile(path.resolve(sourcePath), copyPath);
  return copyPath;
}

async function lookAtApp(commandLineArguments: readonly string[]): Promise<void> {
  const options = parseLookOptions(commandLineArguments);
  if (options.showHelp) {
    process.stdout.write(LOOK_USAGE);
    return;
  }

  const runTag = crypto.randomBytes(4).toString("hex");
  const picturePath = path.resolve(
    options.picturePath ?? path.join(os.tmpdir(), `irudd-text-look-${runTag}.png`),
  );
  const scratchFolder = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-text-look-"));
  try {
    const openFilePath =
      options.openFilePath === undefined
        ? undefined
        : await copyIntoScratchFolder(options.openFilePath, scratchFolder);
    const app = await launchHiddenDesktopApp({
      profile: `look${runTag}`,
      stateDir: path.join(scratchFolder, "state"),
      openFilePath,
      openFolderPath:
        options.openFolderPath === undefined ? undefined : path.resolve(options.openFolderPath),
    });
    try {
      const page = await app.firstWindow();
      const errors = watchPageErrors(page);
      await page.waitForSelector(READY_WINDOW_SELECTOR, { state: "attached" });
      if (options.size) {
        await resizeWindow(app, page, options.size);
      }
      for (const step of options.steps) {
        await runStep(page, step);
      }
      await waitForNextPaint(page);
      await whenStill(page);
      await fs.mkdir(path.dirname(picturePath), { recursive: true });
      await page.screenshot({ path: picturePath, caret: "initial" });
      if (options.checksPage) {
        const findings = await checkPage(page, errors);
        process.stdout.write(describeFindings(findings));
        process.exitCode = findings.some((finding) => finding.isFailure) ? 1 : 0;
      }
    } finally {
      await app.close();
    }
  } finally {
    await fs.rm(scratchFolder, { recursive: true, force: true });
  }
  process.stdout.write(`${picturePath}\n`);
}

try {
  await lookAtApp(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
