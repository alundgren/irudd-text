import path from "node:path";
import { launchBenchmarkApp, typeBurst, waitForPaint } from "../app-session.ts";
import type { BenchmarkFixtures } from "../fixtures.ts";
import { diffCpu, sampleTreeCpu } from "../process-tree.ts";
import { scoreCategory } from "../score.ts";
import type { CategoryScore } from "../types.contract.ts";

export interface CpuScenarioOptions {
  readonly fixtures: BenchmarkFixtures;
  readonly quick: boolean;
}

const SETTLE_MS = 1_500;

export async function runCpuScenario(options: CpuScenarioOptions): Promise<CategoryScore> {
  const startedAt = performance.now();
  const session = await launchBenchmarkApp({
    openFilePath: options.fixtures.codeFilePath,
    waitForFirstLine: true,
  });
  try {
    const { page, rootPid } = session;
    const sheetName = path.basename(options.fixtures.codeFilePath);
    const sheet = page.getByRole("region", { name: sheetName, exact: true });
    await sheet
      .locator(".irudd-editor-line-text")
      .first()
      .click({ position: { x: 12, y: 8 } });
    await waitForPaint(page);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

    const idleWindowMs = options.quick ? 5_000 : 10_000;
    const idleBefore = await sampleTreeCpu(rootPid);
    await new Promise((resolve) => setTimeout(resolve, idleWindowMs));
    const idleAfter = await sampleTreeCpu(rootPid);
    const idleDelta = diffCpu(idleBefore, idleAfter);
    const idleCorePct = (idleDelta.totalCpuMs / idleDelta.elapsedMs) * 100;

    await typeBurst(page, 10, { intervalMs: 12 });
    await waitForPaint(page);
    const keyCount = options.quick ? 60 : 120;
    const typingBefore = await sampleTreeCpu(rootPid);
    await typeBurst(page, keyCount, { intervalMs: 18 });
    await waitForPaint(page);
    const typingAfter = await sampleTreeCpu(rootPid);
    const typingDelta = diffCpu(typingBefore, typingAfter);
    const typingMsPerKey = typingDelta.totalCpuMs / keyCount;

    const host = sheet.locator(".text-host");
    const box = await host.boundingBox();
    if (!box) {
      throw new Error("Could not measure text host bounds for CPU scroll workload.");
    }
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const scrollSteps = options.quick ? 30 : 60;
    const half = Math.floor(scrollSteps / 2);
    const scrollBefore = await sampleTreeCpu(rootPid);
    for (let index = 0; index < scrollSteps; index++) {
      await page.mouse.wheel(0, index < half ? 220 : -220);
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    await waitForPaint(page);
    const scrollAfter = await sampleTreeCpu(rootPid);
    const scrollDelta = diffCpu(scrollBefore, scrollAfter);
    const scrollMsPerSec = (scrollDelta.totalCpuMs / scrollDelta.elapsedMs) * 1_000;

    return scoreCategory(
      "cpu",
      performance.now() - startedAt,
      [
        { id: "cpuIdleCorePct", value: idleCorePct },
        { id: "cpuTypingMsPerKey", value: typingMsPerKey },
        { id: "cpuScrollMsPerSec", value: scrollMsPerSec },
      ],
      {
        idleDelta,
        typingDelta,
        scrollDelta,
      },
    );
  } finally {
    await session.close();
  }
}
