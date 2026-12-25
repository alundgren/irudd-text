import path from "node:path";
import { MOD_KEY, launchBenchmarkApp, typeBurst, waitForPaint } from "../app-session.ts";
import type { BenchmarkFixtures } from "../fixtures.ts";
import { sampleTreeMemory } from "../process-tree.ts";
import { scoreCategory } from "../score.ts";
import type { CategoryScore } from "../types.contract.ts";

export interface MemoryScenarioOptions {
  readonly fixtures: BenchmarkFixtures;
  readonly quick: boolean;
}

const SETTLE_MS = 2_000;

export async function runMemoryScenario(options: MemoryScenarioOptions): Promise<CategoryScore> {
  const startedAt = performance.now();
  const session = await launchBenchmarkApp({
    openFolderPath: options.fixtures.treeRootPath,
    openFilePath: options.fixtures.codeFilePath,
    waitForFirstLine: true,
  });
  try {
    const { page, client, rootPid } = session;
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    const startupV8HeapMib = await session.collectV8HeapMib();
    const startupMemory = await sampleTreeMemory(rootPid);

    const files = options.fixtures.workspaceFiles;
    for (let index = 0; index < files.length; index++) {
      const filePath = files[index]!;
      await client.call("openFile", { path: filePath, activate: true });
      const name = path.basename(filePath);
      const sheet = page.getByRole("region", { name, exact: true });
      await sheet.waitFor();
      if (index < 5) {
        if (name.endsWith(".md")) {
          await sheet.getByRole("radio", { name: "Both" }).click();
        }
        await sheet
          .locator(".irudd-editor-line-text")
          .first()
          .click({ position: { x: 10, y: 8 } });
        await typeBurst(page, 12, { intervalMs: 5 });
      }
      if (index < files.length - 1) {
        await sheet.getByRole("button", { name: "Put in the stash" }).click();
        await waitForPaint(page);
      }
    }

    await page.keyboard.press(`${MOD_KEY}+9`);
    await page.waitForSelector("[data-desk][data-stash-open]");
    await new Promise((resolve) => setTimeout(resolve, 350));
    await page.keyboard.press(`${MOD_KEY}+9`);
    await page.waitForSelector("[data-desk]:not([data-stash-open])");
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

    const workloadV8HeapMib = await session.collectV8HeapMib();
    const workloadMemory = await sampleTreeMemory(rootPid);

    return scoreCategory(
      "memory",
      performance.now() - startedAt,
      [
        {
          id: "memoryStartupMib",
          value: startupMemory.trueMemoryMib,
          details: {
            metricName: startupMemory.metricName,
            ussMib: startupMemory.ussMib,
            rssMib: startupMemory.rssMib,
            v8HeapUsedMib: startupV8HeapMib,
            processCount: startupMemory.processCount,
          },
        },
        {
          id: "memoryWorkloadMib",
          value: workloadMemory.trueMemoryMib,
          details: {
            metricName: workloadMemory.metricName,
            ussMib: workloadMemory.ussMib,
            rssMib: workloadMemory.rssMib,
            v8HeapUsedMib: workloadV8HeapMib,
            processCount: workloadMemory.processCount,
          },
        },
      ],
      {
        startupMemory,
        workloadMemory,
        startupV8HeapMib,
        workloadV8HeapMib,
      },
    );
  } finally {
    await session.close();
  }
}
