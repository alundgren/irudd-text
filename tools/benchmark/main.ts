import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createBenchmarkFixtures, type BenchmarkFixtures } from "./fixtures.ts";
import { formatComparisonText, formatReportText, writeReportFiles } from "./report.ts";
import { runActionsScenario } from "./scenarios/actions.ts";
import { runCpuScenario } from "./scenarios/cpu.ts";
import { runDiskScenario } from "./scenarios/disk.ts";
import { runMemoryScenario } from "./scenarios/memory.ts";
import { runStartupScenario } from "./scenarios/startup.ts";
import { buildReport, scoreCategory } from "./score.ts";
import {
  ALL_BENCHMARK_CATEGORIES,
  type BenchmarkCategory,
  type BenchmarkEnvironment,
  type BenchmarkReport,
  type CategoryScore,
} from "./types.contract.ts";

const runFile = promisify(execFile);

const USAGE = `Usage: node tools/benchmark/main.ts [options]

Options:
  --only <list>        Comma-separated categories: actions,startup,memory,cpu,disk
  --quick              Shorter sample counts for fast iteration
  --out <dir>          Directory for JSON and text reports (default: tmpdir/irudd-text-bench)
  --label <name>       Optional label stored in the report metadata
  --compare <a> <b>    Compare two saved JSON benchmark reports
  --help               Show this help
`;

interface ParsedArgs {
  readonly categories: readonly BenchmarkCategory[];
  readonly quick: boolean;
  readonly outDir: string;
  readonly label?: string | undefined;
  readonly compare?: readonly [string, string] | undefined;
  readonly showHelp: boolean;
}

function parseCategoryList(raw: string): readonly BenchmarkCategory[] {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new Error("--only requires at least one category.");
  }
  const seen = new Set<BenchmarkCategory>();
  for (const part of parts) {
    if (!ALL_BENCHMARK_CATEGORIES.includes(part as BenchmarkCategory)) {
      throw new Error(
        `Unknown benchmark category "${part}". Valid: ${ALL_BENCHMARK_CATEGORIES.join(", ")}.`,
      );
    }
    seen.add(part as BenchmarkCategory);
  }
  return ALL_BENCHMARK_CATEGORIES.filter((category) => seen.has(category));
}

function requireNextArg(argv: readonly string[], index: number, flag: string): string {
  const next = argv[index + 1];
  if (next === undefined) {
    throw new Error(`${flag} requires a value.`);
  }
  return next;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  let categories: readonly BenchmarkCategory[] = ALL_BENCHMARK_CATEGORIES;
  let quick = false;
  let outDir = path.join(os.tmpdir(), "irudd-text-bench");
  let label: string | undefined;
  let compare: readonly [string, string] | undefined;
  let showHelp = false;

  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!;
    if (token === "--help" || token === "-h") {
      showHelp = true;
    } else if (token === "--quick") {
      quick = true;
    } else if (token === "--only") {
      categories = parseCategoryList(requireNextArg(argv, index, token));
      index++;
    } else if (token === "--out") {
      outDir = requireNextArg(argv, index, token);
      index++;
    } else if (token === "--label") {
      label = requireNextArg(argv, index, token);
      index++;
    } else if (token === "--compare") {
      const first = requireNextArg(argv, index, token);
      const second = requireNextArg(argv, index + 1, token);
      compare = [first, second];
      index += 2;
    } else {
      throw new Error(`Unknown option "${token}".`);
    }
  }
  return { categories, quick, outDir, label, compare, showHelp };
}

async function readGitInfo(): Promise<{ readonly commit: string; readonly dirty: boolean }> {
  try {
    const [{ stdout: rev }, { stdout: status }] = await Promise.all([
      runFile("git", ["rev-parse", "--short", "HEAD"]),
      runFile("git", ["status", "--porcelain"]),
    ]);
    return { commit: rev.trim(), dirty: status.trim().length > 0 };
  } catch {
    return { commit: "unknown", dirty: true };
  }
}

async function collectEnvironment(
  quick: boolean,
  label: string | undefined,
): Promise<BenchmarkEnvironment> {
  const git = await readGitInfo();
  const cpus = os.cpus();
  return {
    timestamp: new Date().toISOString(),
    gitCommit: git.commit,
    gitDirty: git.dirty,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: cpus[0]?.model ?? "unknown",
    cpuCount: cpus.length,
    totalMemoryMib: Math.round(os.totalmem() / (1024 * 1024)),
    loadAvg1m: os.loadavg()[0] ?? 0,
    nodeVersion: process.version,
    quick,
    label,
  };
}

async function runCategory(
  category: BenchmarkCategory,
  fixtures: BenchmarkFixtures,
  quick: boolean,
): Promise<CategoryScore> {
  process.stdout.write(`Running category: ${category}...\n`);
  if (category === "actions") {
    return runActionsScenario({ fixtures, quick });
  }
  if (category === "startup") {
    return runStartupScenario({ fixtures, quick });
  }
  if (category === "memory") {
    return runMemoryScenario({ fixtures, quick });
  }
  if (category === "cpu") {
    return runCpuScenario({ fixtures, quick });
  }
  return runDiskScenario({ fixtures, quick });
}

async function compareReports(firstPath: string, secondPath: string): Promise<void> {
  const [firstRaw, secondRaw] = await Promise.all([
    fs.readFile(firstPath, "utf8"),
    fs.readFile(secondPath, "utf8"),
  ]);
  const first = JSON.parse(firstRaw) as BenchmarkReport;
  const second = JSON.parse(secondRaw) as BenchmarkReport;
  process.stdout.write(formatComparisonText(first, second));
}

async function runCategorySafely(
  category: BenchmarkCategory,
  fixtures: BenchmarkFixtures,
  quick: boolean,
): Promise<{ readonly result: CategoryScore; readonly failed: boolean }> {
  const startedAt = performance.now();
  try {
    return { result: await runCategory(category, fixtures, quick), failed: false };
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`Category ${category} failed: ${message}\n`);
    return {
      result: scoreCategory(category, performance.now() - startedAt, [], { error: message }),
      failed: true,
    };
  }
}

async function main(argv: readonly string[]): Promise<void> {
  const parsed = parseArgs(argv);
  if (parsed.showHelp) {
    process.stdout.write(USAGE);
    return;
  }
  if (parsed.compare) {
    await compareReports(parsed.compare[0], parsed.compare[1]);
    return;
  }

  const startedAt = performance.now();
  const environment = await collectEnvironment(parsed.quick, parsed.label);
  const fixtures = await createBenchmarkFixtures();
  try {
    const categories: CategoryScore[] = [];
    let anyFailed = false;
    for (const category of parsed.categories) {
      const outcome = await runCategorySafely(category, fixtures, parsed.quick);
      anyFailed ||= outcome.failed;
      categories.push(outcome.result);
      process.stdout.write(
        `Finished ${category}: score ${outcome.result.score.toFixed(1)} / 1000 (${(outcome.result.durationMs / 1_000).toFixed(1)}s)\n`,
      );
    }
    const report = buildReport({
      environment,
      categories,
      totalDurationMs: performance.now() - startedAt,
    });
    const saved = await writeReportFiles(report, parsed.outDir);
    process.stdout.write(`\n${formatReportText(report)}\n`);
    process.stdout.write(`Saved JSON: ${saved.jsonPath}\nSaved text: ${saved.textPath}\n`);
    if (anyFailed) {
      process.exitCode = 1;
    }
  } finally {
    await fixtures.cleanup();
  }
}

void main(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
