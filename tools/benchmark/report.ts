import fs from "node:fs/promises";
import path from "node:path";
import {
  ALL_BENCHMARK_CATEGORIES,
  MAX_SCORE,
  type BenchmarkEnvironment,
  type BenchmarkReport,
  type CategoryScore,
  type ProcessIoSample,
  type ScoredMetric,
  type TreeMemorySnapshot,
} from "./types.contract.ts";

const NOT_AVAILABLE = "n/a";
const DIAGNOSTIC_SEARCH_DEPTH = 4;
const KIB_PER_MIB = 1_024;
const MS_PER_SECOND = 1_000;
const WHOLE_NUMBER = createNumberFormat(0);
const ONE_DECIMAL = createNumberFormat(1);
const TWO_DECIMALS = createNumberFormat(2);
const MEMORY_COLUMNS = ["Process", "PID", "True MiB", "USS MiB", "RSS MiB"];
const DISK_COUNTERS = [
  "writeBytes",
  "wchar",
  "syscw",
  "readBytes",
  "rchar",
  "syscr",
  "cancelledWriteBytes",
] as const;

type DiskCounters = Pick<ProcessIoSample, (typeof DISK_COUNTERS)[number]>;

interface NamedDiagnostic<Value> {
  readonly name: string;
  readonly value: Value;
}

function createNumberFormat(decimals: number): Intl.NumberFormat {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatNumber(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return NOT_AVAILABLE;
  }
  const size = Math.abs(value);
  if (size >= 1_000 || Number.isInteger(value)) {
    return WHOLE_NUMBER.format(value);
  }
  return (size >= 100 ? ONE_DECIMAL : TWO_DECIMALS).format(value);
}

function formatScore(score: number | null | undefined): string {
  return typeof score === "number" && Number.isFinite(score) ? score.toFixed(1) : NOT_AVAILABLE;
}

function withSign(value: number, text: string): string {
  return value > 0 ? `+${text}` : text;
}

function formatTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const cells = rows.map((row) => row.map((cell) => cell.replaceAll("|", "\\|")));
  const widths = headers.map((header, column) =>
    Math.max(3, header.length, ...cells.map((row) => row[column]!.length)),
  );
  const formatRow = (row: readonly string[]) =>
    `| ${row
      .map((cell, column) =>
        column === 0 ? cell.padEnd(widths[column]!) : cell.padStart(widths[column]!),
      )
      .join(" | ")} |`;
  const divider = `| ${widths
    .map((width, column) => (column === 0 ? "-".repeat(width) : `${"-".repeat(width - 1)}:`))
    .join(" | ")} |`;
  return [formatRow(headers), divider, ...cells.map(formatRow)].join("\n");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function isMemorySnapshot(value: unknown): value is TreeMemorySnapshot {
  return (
    isRecord(value) &&
    typeof value["trueMemoryMib"] === "number" &&
    Array.isArray(value["processes"])
  );
}

function hasDiskCounters(value: unknown): value is DiskCounters {
  return isRecord(value) && DISK_COUNTERS.every((counter) => counter in value);
}

function findDiagnostics<Value>(
  container: unknown,
  matches: (value: unknown) => value is Value,
  parentNames: readonly string[] = [],
): readonly NamedDiagnostic<Value>[] {
  if (!isRecord(container) || parentNames.length >= DIAGNOSTIC_SEARCH_DEPTH) {
    return [];
  }
  return Object.entries(container).flatMap(([key, value]) => {
    const names = [...parentNames, key];
    return matches(value)
      ? [{ name: names.join("."), value }]
      : findDiagnostics(value, matches, names);
  });
}

function findCategoryDiagnostics<Value>(
  category: CategoryScore,
  matches: (value: unknown) => value is Value,
): readonly NamedDiagnostic<Value>[] {
  const found = findDiagnostics(category.diagnostics, matches);
  return found.length > 0
    ? found
    : category.metrics.flatMap(({ definition, measurement }) =>
        findDiagnostics(measurement.details, matches, [definition.id]),
      );
}

function formatEnvironment(environment: BenchmarkEnvironment): string {
  const commit = `${environment.gitCommit}${environment.gitDirty ? " (with uncommitted changes)" : ""}`;
  return [
    ...(environment.label === undefined ? [] : [`Label:    ${environment.label}`]),
    `Time:     ${environment.timestamp}`,
    `Commit:   ${commit}`,
    `System:   ${environment.platform} ${environment.osRelease} ${environment.arch}, Node ${environment.nodeVersion}`,
    `CPU:      ${environment.cpuModel} x ${environment.cpuCount}, load ${formatNumber(environment.loadAvg1m)}`,
    `Memory:   ${formatNumber(environment.totalMemoryMib)} MiB`,
    `Mode:     ${environment.quick ? "quick" : "full"}`,
  ].join("\n");
}

function hasFailed({ measurement }: ScoredMetric): boolean {
  return measurement.failed === true || !Number.isFinite(measurement.value);
}

function formatMetricValue(metric: ScoredMetric): string {
  return hasFailed(metric)
    ? "FAILED"
    : `${formatNumber(metric.measurement.value)} ${metric.definition.unit}`;
}

function formatMetricRow(metric: ScoredMetric): readonly string[] {
  const { definition, measurement, score, weightedContribution } = metric;
  const { distribution } = measurement;
  const formatPercentile = (value: number | undefined) =>
    value === undefined ? "-" : formatNumber(value);
  return [
    definition.label,
    formatMetricValue(metric),
    formatPercentile(distribution?.p50),
    formatPercentile(distribution?.p95),
    formatPercentile(distribution?.p99),
    formatNumber(definition.halfPoint),
    formatScore(score),
    formatNumber(weightedContribution),
  ];
}

function formatCategory(category: CategoryScore): string {
  const failures = category.metrics
    .filter(hasFailed)
    .map(
      ({ definition, measurement }) =>
        `- FAILED ${definition.label}: ${measurement.error ?? "no reason given"}`,
    );
  const table = formatTable(
    ["Metric", "Raw value", "p50", "p95", "p99", "Half-point", "Score", "Contribution"],
    category.metrics.map(formatMetricRow),
  );
  return [
    `## ${category.category}: ${formatScore(category.score)}`,
    table,
    ...(failures.length > 0 ? [failures.join("\n")] : []),
  ].join("\n\n");
}

function formatMemorySnapshot({ name, value }: NamedDiagnostic<TreeMemorySnapshot>): string {
  const table = formatTable(MEMORY_COLUMNS, [
    ...value.processes.map((sample) => [
      sample.name,
      String(sample.pid),
      formatNumber(sample.pssKiB / KIB_PER_MIB),
      formatNumber(sample.ussKiB / KIB_PER_MIB),
      formatNumber(sample.rssKiB / KIB_PER_MIB),
    ]),
    [
      "Total",
      `${value.processCount} processes`,
      formatNumber(value.trueMemoryMib),
      formatNumber(value.ussMib),
      formatNumber(value.rssMib),
    ],
  ]);
  return `### ${name} (True = ${value.metricName})\n\n${table}`;
}

function formatMemorySection(report: BenchmarkReport): readonly string[] {
  const snapshots = report.categories.flatMap((category) =>
    findCategoryDiagnostics(category, isMemorySnapshot),
  );
  return snapshots.length === 0
    ? []
    : [
        "## Memory breakdown",
        "The RSS total counts shared memory once per process, so it is higher than real use.",
        ...snapshots.map(formatMemorySnapshot),
      ];
}

function formatDiskSection(report: BenchmarkReport): readonly string[] {
  const samples = report.categories.flatMap((category) =>
    findCategoryDiagnostics(category, hasDiskCounters),
  );
  return samples.length === 0
    ? []
    : [
        "## Disk breakdown",
        "writeBytes is what was sent to the disk. wchar is everything passed to write calls, including pipes and cached writes.",
        formatTable(
          ["Sample", ...DISK_COUNTERS],
          samples.map(({ name, value }) => [
            name,
            ...DISK_COUNTERS.map((counter) => formatNumber(value[counter])),
          ]),
        ),
      ];
}

function formatOverallScore(report: BenchmarkReport): string {
  return report.overallScore === null
    ? `Overall Score: ${NOT_AVAILABLE} (only ${report.categoriesRun.join(", ")} ran)\nPartial Score: ${formatScore(report.partialWeightedScore)} / ${MAX_SCORE}`
    : `Overall Score: ${formatScore(report.overallScore)} / ${MAX_SCORE}`;
}

export function formatReportText(report: BenchmarkReport): string {
  const summary = formatTable(
    ["Category", "Score", "Weight", "Duration"],
    report.categories.map(({ category, score, weight, durationMs }) => [
      category,
      formatScore(score),
      `${weight}%`,
      `${formatNumber(durationMs / MS_PER_SECOND)} s`,
    ]),
  );
  const sections = [
    "# irudd-text benchmark",
    `${formatOverallScore(report)}\nLower is better.`,
    `${formatEnvironment(report.environment)}\nDuration: ${formatNumber(report.totalDurationMs / MS_PER_SECOND)} s`,
    summary,
    ...report.categories.map(formatCategory),
    ...formatMemorySection(report),
    ...formatDiskSection(report),
  ];
  return `${sections.join("\n\n")}\n`;
}

function formatChange(
  before: number | null | undefined,
  after: number | null | undefined,
  format: (value: number | null | undefined) => string,
): string {
  const values = `${format(before)} -> ${format(after)}`;
  if (!Number.isFinite(before) || !Number.isFinite(after)) {
    return values;
  }
  const delta = after! - before!;
  const percent = (delta / Math.abs(before!)) * 100;
  const percentText = Number.isFinite(percent)
    ? withSign(percent, `${percent.toFixed(1)}%`)
    : NOT_AVAILABLE;
  return `${values} (${withSign(delta, format(delta))}, ${percentText})`;
}

function comparableValue(metric: ScoredMetric | undefined): number | undefined {
  return metric === undefined || hasFailed(metric) ? undefined : metric.measurement.value;
}

function formatMetricComparison(
  baseline: BenchmarkReport,
  candidate: BenchmarkReport,
): readonly (readonly string[])[] {
  const metricsBefore = baseline.categories.flatMap(({ metrics }) => metrics);
  const metricsAfter = candidate.categories.flatMap(({ metrics }) => metrics);
  const before = new Map(metricsBefore.map((metric) => [metric.definition.id, metric]));
  const after = new Map(metricsAfter.map((metric) => [metric.definition.id, metric]));
  const definitions = new Map(
    [...metricsBefore, ...metricsAfter].map(({ definition }) => [definition.id, definition]),
  );
  return [...definitions.values()].map(({ id, label, unit }) => [
    `${label} (${unit})`,
    formatChange(comparableValue(before.get(id)), comparableValue(after.get(id)), formatNumber),
    formatChange(before.get(id)?.score, after.get(id)?.score, formatScore),
  ]);
}

function describeEnvironmentDifferences(
  baseline: BenchmarkEnvironment,
  candidate: BenchmarkEnvironment,
): readonly string[] {
  const fields = ["platform", "osRelease", "arch", "cpuModel", "cpuCount", "quick"] as const;
  const differences = fields
    .filter((field) => baseline[field] !== candidate[field])
    .map((field) => `- ${field}: ${baseline[field]} -> ${candidate[field]}`);
  return differences.length === 0
    ? []
    : [
        `WARNING: these runs used different settings, so the numbers may not compare.\n${differences.join("\n")}`,
      ];
}

function describeRun({ environment }: BenchmarkReport): string {
  const label = environment.label === undefined ? "" : `${environment.label}, `;
  return `${label}${environment.gitCommit}${environment.gitDirty ? " + changes" : ""}, ${environment.timestamp}`;
}

export function formatComparisonText(
  baseline: BenchmarkReport,
  candidate: BenchmarkReport,
): string {
  const categoryScore = (report: BenchmarkReport, name: string) =>
    report.categories.find(({ category }) => category === name)?.score;
  const comparedCategories = ALL_BENCHMARK_CATEGORIES.filter(
    (category) =>
      baseline.categoriesRun.includes(category) || candidate.categoriesRun.includes(category),
  );
  const ranSameCategories = comparedCategories.every(
    (category) =>
      baseline.categoriesRun.includes(category) && candidate.categoriesRun.includes(category),
  );
  const scoreRows = [
    ["Overall", formatChange(baseline.overallScore, candidate.overallScore, formatScore)],
    ...(ranSameCategories
      ? [
          [
            "Categories that ran",
            formatChange(
              baseline.partialWeightedScore,
              candidate.partialWeightedScore,
              formatScore,
            ),
          ],
        ]
      : []),
    ...comparedCategories.map((category) => [
      category,
      formatChange(
        categoryScore(baseline, category),
        categoryScore(candidate, category),
        formatScore,
      ),
    ]),
  ];
  const sections = [
    "# irudd-text benchmark comparison",
    `Before: ${describeRun(baseline)}\nAfter:  ${describeRun(candidate)}\nLower is better.`,
    ...describeEnvironmentDifferences(baseline.environment, candidate.environment),
    formatTable(["Score", "Before -> after (delta, %)"], scoreRows),
    formatTable(
      ["Metric", "Value before -> after (delta, %)", "Score before -> after (delta, %)"],
      formatMetricComparison(baseline, candidate),
    ),
  ];
  return `${sections.join("\n\n")}\n`;
}

export async function writeReportFiles(
  report: BenchmarkReport,
  outputDir: string,
): Promise<{ jsonPath: string; textPath: string }> {
  const timestamp = report.environment.timestamp.replaceAll(/[^\w-]/g, "-");
  const basePath = path.join(path.resolve(outputDir), `benchmark-${timestamp}`);
  const jsonPath = `${basePath}.json`;
  const textPath = `${basePath}.txt`;
  await fs.mkdir(outputDir, { recursive: true });
  await Promise.all([
    fs.writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8"),
    fs.writeFile(textPath, formatReportText(report), "utf8"),
  ]);
  return { jsonPath, textPath };
}
