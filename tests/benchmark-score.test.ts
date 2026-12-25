import { describe, expect, it } from "vite-plus/test";
import {
  describeProcess,
  diffCpu,
  diffIo,
  parseFootprintKiB,
  parseProcIo,
  parseProcStat,
  parsePsRows,
  parseSmapsRollup,
} from "../tools/benchmark/process-tree.ts";
import { formatComparisonText, formatReportText } from "../tools/benchmark/report.ts";
import {
  buildReport,
  hyperbolicScore,
  scoreCategory,
  scoreMeasurement,
  summarizeSamples,
} from "../tools/benchmark/score.ts";
import {
  ALL_BENCHMARK_CATEGORIES,
  CATEGORY_WEIGHTS,
  MAX_SCORE,
  METRIC_DEFINITIONS,
  type BenchmarkCategory,
  type BenchmarkEnvironment,
  type MetricId,
  type ProcessIoSample,
  type TreeIoSnapshot,
} from "../tools/benchmark/types.contract.ts";

const ENVIRONMENT: BenchmarkEnvironment = {
  timestamp: "2026-01-02T03:04:05.678Z",
  gitCommit: "abc1234",
  gitDirty: false,
  platform: "linux",
  arch: "x64",
  osRelease: "7.0.0",
  cpuModel: "Test CPU",
  cpuCount: 4,
  totalMemoryMib: 16_384,
  loadAvg1m: 0.5,
  nodeVersion: "v26.15.1",
  quick: true,
};

const SMAPS_ROLLUP = `5b9807ed6000-7ffdad1cb000 ---p 00000000 00:00 0                          [rollup]
Rss:                7568 kB
Pss:                5222 kB
Pss_Dirty:          1376 kB
Shared_Clean:       2600 kB
Shared_Dirty:         64 kB
Private_Clean:      3528 kB
Private_Dirty:      1376 kB
Swap:                  0 kB
`;

const PROC_IO = `rchar: 3224841
wchar: 698
syscr: 26
syscw: 7
read_bytes: 4096
write_bytes: 8192
cancelled_write_bytes: 512
`;

function definitionOf(id: MetricId) {
  return METRIC_DEFINITIONS.find((definition) => definition.id === id)!;
}

function scoreAtHalfPoint(category: BenchmarkCategory, factor = 1) {
  const measurements = METRIC_DEFINITIONS.filter(
    (definition) => definition.category === category,
  ).map(({ id, halfPoint }) => ({ id: id as MetricId, value: halfPoint * factor }));
  return scoreCategory(category, 1_000, measurements, {});
}

function reportOf(categories: readonly BenchmarkCategory[], factor = 1) {
  return buildReport({
    environment: ENVIRONMENT,
    categories: categories.map((category) => scoreAtHalfPoint(category, factor)),
    totalDurationMs: 5_000,
  });
}

function ioSample(pid: number, writeBytes: number): ProcessIoSample {
  return {
    pid,
    name: `process-${pid}`,
    rchar: 0,
    wchar: 0,
    syscr: 0,
    syscw: 0,
    readBytes: 0,
    writeBytes,
    cancelledWriteBytes: 0,
  };
}

function ioSnapshot(timestampMs: number, processes: readonly ProcessIoSample[]): TreeIoSnapshot {
  const writeBytes = processes.reduce((sum, sample) => sum + sample.writeBytes, 0);
  return { ...ioSample(0, writeBytes), timestampMs, processes };
}

describe("benchmark weights", () => {
  it("add up to 100 and match each category", () => {
    const weightOf = (category?: BenchmarkCategory) =>
      METRIC_DEFINITIONS.filter(
        (definition) => category === undefined || definition.category === category,
      ).reduce((sum, definition) => sum + definition.weight, 0);

    expect(weightOf()).toBeCloseTo(100, 10);
    for (const category of ALL_BENCHMARK_CATEGORIES) {
      expect(weightOf(category)).toBeCloseTo(CATEGORY_WEIGHTS[category], 10);
    }
  });
});

describe("benchmark scores", () => {
  it("rise from 0 through 500 at the half-point towards 1000", () => {
    const scores = [0, 1, 8, 16, 32, 1_000, 1_000_000].map((value) => hyperbolicScore(value, 16));

    expect(hyperbolicScore(-5, 16)).toBe(0);
    expect(scores[0]).toBe(0);
    expect(scores[3]).toBe(500);
    expect(scores).toEqual([...new Set(scores)].sort((left, right) => left - right));
    expect(scores.at(-1)).toBeGreaterThan(999);
    expect(scores.at(-1)).toBeLessThan(MAX_SCORE);
  });

  it("give a failed or unreadable metric the worst score", () => {
    const definition = definitionOf("startupFileMs");
    const scoreOf = (value: number, failed = false) =>
      scoreMeasurement(definition, { id: "startupFileMs", value, failed }).score;

    expect(scoreOf(1, true)).toBe(MAX_SCORE);
    expect(scoreOf(Number.NaN)).toBe(MAX_SCORE);
    expect(scoreOf(Number.POSITIVE_INFINITY)).toBe(MAX_SCORE);
  });

  it("blend the percentiles of a latency metric", () => {
    const distribution = { count: 3, min: 0, p50: 0, p95: 16, p99: 48, max: 48, mean: 20 };
    const scored = scoreMeasurement(definitionOf("typingCodeMs"), {
      id: "typingCodeMs",
      value: 0,
      distribution,
    });

    expect(scored.score).toBeCloseTo(0.35 * 500 + 0.25 * 750, 10);
    expect(scored.weightedContribution).toBeCloseTo((scored.score * 8) / 100, 10);
  });

  it("use the full 0 to 1000 range within one category", () => {
    expect(scoreAtHalfPoint("disk").score).toBeCloseTo(500, 10);
    expect(scoreCategory("memory", 1, [], {}).score).toBeCloseTo(MAX_SCORE, 10);
  });

  it("reject metrics from another category or measured twice", () => {
    const measurement = { id: "startupFileMs", value: 1 } as const;

    expect(() => scoreCategory("disk", 1, [measurement], {})).toThrow("does not belong");
    expect(() => scoreCategory("startup", 1, [measurement, measurement], {})).toThrow("twice");
  });

  it("give an overall score only when every category ran", () => {
    const complete = reportOf(ALL_BENCHMARK_CATEGORIES);
    const partial = reportOf(["startup", "disk"]);

    expect(complete.overallScore).toBeCloseTo(500, 10);
    expect(complete.partialWeightedScore).toBeCloseTo(500, 10);
    expect(partial.overallScore).toBeNull();
    expect(partial.partialWeightedScore).toBeCloseTo(500, 10);
  });
});

describe("sample summaries", () => {
  it("interpolate percentiles whatever the sample order", () => {
    const samples = Array.from({ length: 101 }, (_, index) => 100 - index);

    expect(summarizeSamples(samples)).toEqual({
      count: 101,
      min: 0,
      p50: 50,
      p95: 95,
      p99: 99,
      max: 100,
      mean: 50,
    });
    expect(summarizeSamples([10, 20]).p50).toBe(15);
    expect(summarizeSamples([7]).p99).toBe(7);
  });

  it("reject samples that cannot be summarized", () => {
    expect(() => summarizeSamples([])).toThrow("empty");
    expect(() => summarizeSamples([1, Number.NaN])).toThrow("not finite");
  });
});

describe("process readings", () => {
  it("separate proportional, private and resident memory", () => {
    expect(parseSmapsRollup(SMAPS_ROLLUP)).toEqual({
      pssKiB: 5_222,
      ussKiB: 4_904,
      rssKiB: 7_568,
      privateCleanKiB: 3_528,
      privateDirtyKiB: 1_376,
      sharedCleanKiB: 2_600,
      sharedDirtyKiB: 64,
    });
    expect(() => parseSmapsRollup("Rss: 10 kB\n")).toThrow("Private_Clean");
  });

  it("find the fields after a process name with spaces and brackets", () => {
    const text =
      "4242 (Web Content (2) x) S 4000 4000 4000 0 -1 4194304 21464 0 3 0 157 43 9 8 20 0 12 0 99 1 2\n";

    expect(parseProcStat(text)).toEqual({
      pid: 4_242,
      name: "Web Content (2) x",
      state: "S",
      parentPid: 4_000,
      userTicks: 157,
      systemTicks: 43,
    });
    expect(() => parseProcStat("4242 (cut off")).toThrow("incomplete");
  });

  it("read every disk counter", () => {
    expect(parseProcIo(PROC_IO)).toEqual({
      rchar: 3_224_841,
      wchar: 698,
      syscr: 26,
      syscw: 7,
      readBytes: 4_096,
      writeBytes: 8_192,
      cancelledWriteBytes: 512,
    });
  });

  it("read macOS process and footprint text", () => {
    const text = [
      "  501     1 S    20480   1:02.50 /Applications/A B.app/Contents/MacOS/A B",
      "  502   501 Z        0   0:00.00 (gone)",
    ].join("\n");

    expect(parsePsRows(text)).toEqual([
      { pid: 501, parentPid: 1, name: "A B", rssKiB: 20_480, cpuMs: 62_500 },
    ]);
    expect(parseFootprintKiB("A B [501]: 64-bit    Footprint: 12 MB (16384 bytes per page)")).toBe(
      12_288,
    );
    expect(parseFootprintKiB("no such process")).toBeUndefined();
  });

  it("name an Electron process after its job", () => {
    const service = "electron --type=utility --utility-sub-type=node.mojom.NodeService --lang=en";

    expect(describeProcess("electron", "electron --type=gpu-process")).toBe(
      "electron (gpu-process)",
    );
    expect(describeProcess("electron", service)).toBe("electron (NodeService)");
    expect(describeProcess("electron", "electron main.mjs")).toBe("electron");
  });
});

describe("changes between two process readings", () => {
  it("count new processes and ignore the past of one that exited", () => {
    const before = ioSnapshot(1_000, [ioSample(1, 100), ioSample(2, 500)]);
    const inherited = ioSnapshot(3_000, [ioSample(1, 610), ioSample(3, 5)]);
    const notInherited = ioSnapshot(3_000, [ioSample(1, 110), ioSample(3, 5)]);

    expect(diffIo(before, inherited)).toMatchObject({ elapsedMs: 2_000, writeBytes: 15 });
    expect(diffIo(before, notInherited).writeBytes).toBe(15);
  });

  it("never report negative CPU time", () => {
    const before = {
      timestampMs: 0,
      totalCpuMs: 120,
      processes: [
        { pid: 1, name: "main", cpuMs: 100 },
        { pid: 2, name: "helper", cpuMs: 20 },
      ],
    };
    const after = {
      timestampMs: 50,
      totalCpuMs: 130,
      processes: [
        { pid: 1, name: "main", cpuMs: 130 },
        { pid: 2, name: "helper", cpuMs: 0 },
      ],
    };

    expect(diffCpu(before, after)).toMatchObject({ elapsedMs: 50, totalCpuMs: 30 });
  });

  it("fail when the app itself exited", () => {
    const before = ioSnapshot(0, [ioSample(1, 100), ioSample(2, 5)]);

    expect(() => diffIo(before, ioSnapshot(1, [ioSample(2, 5)]))).toThrow("not running");
  });
});

describe("benchmark reports", () => {
  it("show the overall score, every metric and why one failed", () => {
    const text = formatReportText(reportOf(ALL_BENCHMARK_CATEGORIES));
    const failed = formatReportText(
      buildReport({
        environment: ENVIRONMENT,
        categories: [
          scoreCategory(
            "startup",
            1,
            [{ id: "startupFileMs", value: 0, failed: true, error: "window never opened" }],
            {},
          ),
        ],
        totalDurationMs: 1,
      }),
    );

    expect(text).toContain("Overall Score: 500.0 / 1000");
    for (const { label } of METRIC_DEFINITIONS) {
      expect(text).toContain(label);
    }
    expect(failed).toContain("FAILED Startup time (single file): window never opened");
  });

  it("compare scores and survive a round trip through JSON", () => {
    const baseline = JSON.parse(JSON.stringify(reportOf(["startup"]))) as ReturnType<
      typeof reportOf
    >;
    const text = formatComparisonText(baseline, reportOf(["startup"], 3));

    expect(text).toContain("500.0 -> 750.0 (+250.0, +50.0%)");
    expect(text).toContain("1,000 -> 3,000 (+2,000, +200.0%)");
  });
});
