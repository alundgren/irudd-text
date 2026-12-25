import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { launchBenchmarkApp, waitForPaint } from "../app-session.ts";
import type { BenchmarkFixtures } from "../fixtures.ts";
import { scoreCategory, summarizeSamples } from "../score.ts";
import type { CategoryScore } from "../types.contract.ts";

export interface StartupScenarioOptions {
  readonly fixtures: BenchmarkFixtures;
  readonly quick: boolean;
}

async function seedFolderWorkspaceState(fixtures: BenchmarkFixtures): Promise<string> {
  const seedDir = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-bench-startup-seed-"));
  const session = await launchBenchmarkApp({
    stateDir: seedDir,
    profile: "benchseed",
    openFolderPath: fixtures.treeRootPath,
    keepStateDir: true,
  });
  try {
    const { page, client } = session;
    const files = fixtures.workspaceFiles.slice(0, 8);
    for (const filePath of files.slice(0, 6)) {
      await client.call("openFile", { path: filePath, activate: true });
      const name = path.basename(filePath);
      const sheet = page.getByRole("region", { name, exact: true });
      await sheet.waitFor();
      await sheet.getByRole("button", { name: "Put in the stash" }).click();
      await waitForPaint(page);
    }
    await client.call("openFile", { path: files[6]!, activate: true });
    await page.getByRole("region", { name: path.basename(files[6]!), exact: true }).waitFor();
    await client.call("openFile", { path: files[7]!, activate: true });
    await page.getByRole("region", { name: path.basename(files[7]!), exact: true }).waitFor();
    await new Promise((resolve) => setTimeout(resolve, 600));
  } finally {
    await session.close();
  }
  return seedDir;
}

async function copyDir(source: string): Promise<string> {
  const target = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-bench-startup-copy-"));
  await fs.cp(source, target, { recursive: true });
  return target;
}

export async function runStartupScenario(options: StartupScenarioOptions): Promise<CategoryScore> {
  const startedAt = performance.now();
  const runs = options.quick ? 3 : 5;
  const fileSamples: number[] = [];
  const fileReadySamples: number[] = [];

  for (let index = 0; index < runs; index++) {
    const session = await launchBenchmarkApp({
      openFilePath: options.fixtures.codeFilePath,
      waitForFirstLine: true,
    });
    fileSamples.push(session.launchToPaintMs);
    fileReadySamples.push(session.launchToReadyMs);
    await session.close();
  }

  const seedDir = await seedFolderWorkspaceState(options.fixtures);
  const folderSamples: number[] = [];
  const folderReadySamples: number[] = [];
  try {
    for (let index = 0; index < runs; index++) {
      const stateCopy = await copyDir(seedDir);
      try {
        const session = await launchBenchmarkApp({
          stateDir: stateCopy,
          profile: "benchseed",
          openFolderPath: options.fixtures.treeRootPath,
          waitForFirstLine: true,
        });
        folderSamples.push(session.launchToPaintMs);
        folderReadySamples.push(session.launchToReadyMs);
        await session.close();
      } finally {
        await fs.rm(stateCopy, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  } finally {
    await fs.rm(seedDir, { recursive: true, force: true }).catch(() => undefined);
  }

  const fileSummary = summarizeSamples(fileSamples);
  const folderSummary = summarizeSamples(folderSamples);
  return scoreCategory(
    "startup",
    performance.now() - startedAt,
    [
      {
        id: "startupFileMs",
        value: fileSummary.p50,
        distribution: fileSummary,
        samples: fileSamples,
      },
      {
        id: "startupFolderMs",
        value: folderSummary.p50,
        distribution: folderSummary,
        samples: folderSamples,
      },
    ],
    {
      runsPerMode: runs,
      fileReadySamplesMs: fileReadySamples,
      folderReadySamplesMs: folderReadySamples,
    },
  );
}
