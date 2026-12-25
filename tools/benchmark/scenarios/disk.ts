import path from "node:path";
import { launchBenchmarkApp, typeBurst, waitForCondition, waitForPaint } from "../app-session.ts";
import type { BenchmarkFixtures } from "../fixtures.ts";
import { diffIo, sampleTreeIo } from "../process-tree.ts";
import { scoreCategory } from "../score.ts";
import type { CategoryScore, TreeIoSnapshot } from "../types.contract.ts";

export interface DiskScenarioOptions {
  readonly fixtures: BenchmarkFixtures;
  readonly quick: boolean;
}

const SETTLE_MS = 1_500;
const FLUSH_WAIT_MS = 300;
const MS_PER_MINUTE = 60_000;

async function measureEditorDiskWorkload(
  fixtures: BenchmarkFixtures,
  quick: boolean,
): Promise<{
  readonly startupIo: TreeIoSnapshot;
  readonly idleIo: ReturnType<typeof diffIo>;
  readonly typingIo: ReturnType<typeof diffIo>;
  readonly keyCount: number;
}> {
  const session = await launchBenchmarkApp({
    openFilePath: fixtures.codeFilePath,
    waitForFirstLine: true,
  });
  try {
    const { page, rootPid } = session;
    const startupIo = await sampleTreeIo(rootPid);
    const sheetName = path.basename(fixtures.codeFilePath);
    await page
      .getByRole("region", { name: sheetName, exact: true })
      .locator(".irudd-editor-line-text")
      .first()
      .click({ position: { x: 12, y: 8 } });
    await waitForPaint(page);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

    const idleWindowMs = quick ? 5_000 : 10_000;
    const idleBefore = await sampleTreeIo(rootPid);
    await new Promise((resolve) => setTimeout(resolve, idleWindowMs));
    const idleAfter = await sampleTreeIo(rootPid);
    const idleIo = diffIo(idleBefore, idleAfter);

    const keyCount = quick ? 60 : 120;
    const typingBefore = await sampleTreeIo(rootPid);
    await typeBurst(page, keyCount, { intervalMs: 18 });
    await waitForPaint(page);
    await new Promise((resolve) => setTimeout(resolve, FLUSH_WAIT_MS));
    const typingAfter = await sampleTreeIo(rootPid);
    const typingIo = diffIo(typingBefore, typingAfter);

    return { startupIo, idleIo, typingIo, keyCount };
  } finally {
    await session.close();
  }
}

async function measureTreeExpandDisk(
  fixtures: BenchmarkFixtures,
  quick: boolean,
): Promise<{ readonly treeExpandIo: ReturnType<typeof diffIo>; readonly expandCount: number }> {
  const session = await launchBenchmarkApp({
    openFolderPath: fixtures.treeRootPath,
  });
  try {
    const { page, rootPid } = session;
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    const expandCount = quick ? 8 : 15;
    const before = await sampleTreeIo(rootPid);
    for (let index = 0; index < expandCount; index++) {
      const dirName = `dir-${String(index).padStart(3, "0")}`;
      const item = page.getByRole("treeitem", { name: dirName, exact: true });
      await item.waitFor();
      await item.click();
      await waitForCondition(async () => (await item.getAttribute("aria-expanded")) === "true");
      await waitForPaint(page);
      await item.click();
      await waitForCondition(async () => (await item.getAttribute("aria-expanded")) === "false");
      await waitForPaint(page);
    }
    const after = await sampleTreeIo(rootPid);
    return { treeExpandIo: diffIo(before, after), expandCount };
  } finally {
    await session.close();
  }
}

export async function runDiskScenario(options: DiskScenarioOptions): Promise<CategoryScore> {
  const startedAt = performance.now();
  const editor = await measureEditorDiskWorkload(options.fixtures, options.quick);
  const tree = await measureTreeExpandDisk(options.fixtures, options.quick);

  const typingWriteBytesPerKey = editor.typingIo.writeBytes / editor.keyCount;
  const typingWriteSyscallsPerKey = editor.typingIo.syscw / editor.keyCount;
  const treeExpandSyscalls = tree.treeExpandIo.syscr / tree.expandCount;
  const idleWriteBytesPerMin = (editor.idleIo.writeBytes / editor.idleIo.elapsedMs) * MS_PER_MINUTE;

  return scoreCategory(
    "disk",
    performance.now() - startedAt,
    [
      { id: "diskTypingWriteBytesPerKey", value: typingWriteBytesPerKey },
      { id: "diskTypingWriteSyscallsPerKey", value: typingWriteSyscallsPerKey },
      { id: "diskTreeExpandSyscalls", value: treeExpandSyscalls },
      { id: "diskStartupReadSyscalls", value: editor.startupIo.syscr },
      { id: "diskIdleWriteBytesPerMin", value: idleWriteBytesPerMin },
    ],
    {
      startupIo: editor.startupIo,
      idleIo: editor.idleIo,
      typingIo: editor.typingIo,
      treeExpandIo: tree.treeExpandIo,
    },
  );
}
