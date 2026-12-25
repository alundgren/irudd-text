import {
  ALL_BENCHMARK_CATEGORIES,
  CATEGORY_WEIGHTS,
  MAX_SCORE,
  METRIC_DEFINITIONS,
  PERCENTILE_WEIGHTS,
  type BenchmarkCategory,
  type BenchmarkEnvironment,
  type BenchmarkReport,
  type CategoryScore,
  type MetricDefinition,
  type MetricMeasurement,
  type PercentileSummary,
  type ScoredMetric,
} from "./types.contract.ts";

const TOTAL_WEIGHT = 100;

function total(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

function interpolatedPercentile(sorted: readonly number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const lower = sorted[Math.floor(position)]!;
  const upper = sorted[Math.ceil(position)]!;
  return lower + (upper - lower) * (position - Math.floor(position));
}

export function summarizeSamples(samples: readonly number[]): PercentileSummary {
  if (samples.length === 0) {
    throw new RangeError("Cannot summarize an empty list of samples.");
  }
  if (!samples.every(Number.isFinite)) {
    throw new RangeError("Cannot summarize samples that are not finite numbers.");
  }
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    count: sorted.length,
    min: sorted[0]!,
    p50: interpolatedPercentile(sorted, 0.5),
    p95: interpolatedPercentile(sorted, 0.95),
    p99: interpolatedPercentile(sorted, 0.99),
    max: sorted.at(-1)!,
    mean: total(sorted) / sorted.length,
  };
}

export function hyperbolicScore(value: number, halfPoint: number): number {
  if (Number.isNaN(value) || value === Number.POSITIVE_INFINITY) {
    return MAX_SCORE;
  }
  return value <= 0 ? 0 : (MAX_SCORE * value) / (value + halfPoint);
}

function rawScore(definition: MetricDefinition, measurement: MetricMeasurement): number {
  if (measurement.failed || !Number.isFinite(measurement.value)) {
    return MAX_SCORE;
  }
  const { distribution } = measurement;
  if (definition.kind === "scalar" || distribution === undefined) {
    return hyperbolicScore(measurement.value, definition.halfPoint);
  }
  return (
    PERCENTILE_WEIGHTS.p50 * hyperbolicScore(distribution.p50, definition.halfPoint) +
    PERCENTILE_WEIGHTS.p95 * hyperbolicScore(distribution.p95, definition.halfPoint) +
    PERCENTILE_WEIGHTS.p99 * hyperbolicScore(distribution.p99, definition.halfPoint)
  );
}

export function scoreMeasurement(
  definition: MetricDefinition,
  measurement: MetricMeasurement,
): ScoredMetric {
  const score = rawScore(definition, measurement);
  return {
    definition,
    measurement,
    score,
    weightedContribution: (score * definition.weight) / TOTAL_WEIGHT,
  };
}

function indexMeasurements(
  category: BenchmarkCategory,
  measurements: readonly MetricMeasurement[],
): ReadonlyMap<string, MetricMeasurement> {
  const measurementsById = new Map<string, MetricMeasurement>();
  for (const measurement of measurements) {
    const definition = METRIC_DEFINITIONS.find(({ id }) => id === measurement.id);
    if (definition?.category !== category) {
      throw new Error(`Metric ${measurement.id} does not belong to category ${category}.`);
    }
    if (measurementsById.has(measurement.id)) {
      throw new Error(`Metric ${measurement.id} was measured twice.`);
    }
    measurementsById.set(measurement.id, measurement);
  }
  return measurementsById;
}

function missingMeasurement(definition: MetricDefinition): MetricMeasurement {
  return {
    id: definition.id as MetricMeasurement["id"],
    value: Number.NaN,
    failed: true,
    error: "The scenario did not report this metric.",
  };
}

export function scoreCategory(
  category: BenchmarkCategory,
  durationMs: number,
  measurements: readonly MetricMeasurement[],
  diagnostics: Readonly<Record<string, unknown>>,
): CategoryScore {
  const measurementsById = indexMeasurements(category, measurements);
  const metrics = METRIC_DEFINITIONS.filter((definition) => definition.category === category).map(
    (definition) =>
      scoreMeasurement(
        definition,
        measurementsById.get(definition.id) ?? missingMeasurement(definition),
      ),
  );
  const weight = CATEGORY_WEIGHTS[category];
  const contribution = total(metrics.map((metric) => metric.weightedContribution));
  return {
    category,
    weight,
    score: (contribution * TOTAL_WEIGHT) / weight,
    durationMs,
    metrics,
    diagnostics,
  };
}

export function buildReport(options: {
  environment: BenchmarkEnvironment;
  categories: readonly CategoryScore[];
  totalDurationMs: number;
}): BenchmarkReport {
  const { environment, categories, totalDurationMs } = options;
  const categoriesRun = categories.map(({ category }) => category);
  if (categoriesRun.length === 0) {
    throw new RangeError("A report needs at least one category.");
  }
  if (new Set(categoriesRun).size !== categoriesRun.length) {
    throw new Error("A report cannot contain the same category twice.");
  }
  const contribution = total(
    categories.flatMap(({ metrics }) => metrics.map((metric) => metric.weightedContribution)),
  );
  const weightRun = total(categories.map(({ weight }) => weight));
  const ranEveryCategory = ALL_BENCHMARK_CATEGORIES.every((category) =>
    categoriesRun.includes(category),
  );
  return {
    schemaVersion: 1,
    environment,
    categoriesRun,
    totalDurationMs,
    overallScore: ranEveryCategory ? contribution : null,
    partialWeightedScore: (contribution * TOTAL_WEIGHT) / weightRun,
    categories,
  };
}
