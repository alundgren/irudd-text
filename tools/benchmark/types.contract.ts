export type BenchmarkCategory = "actions" | "startup" | "memory" | "cpu" | "disk";

export const ALL_BENCHMARK_CATEGORIES: readonly BenchmarkCategory[] = [
  "actions",
  "startup",
  "memory",
  "cpu",
  "disk",
];

export const CATEGORY_WEIGHTS: Readonly<Record<BenchmarkCategory, number>> = {
  actions: 45,
  startup: 20,
  memory: 15,
  cpu: 12,
  disk: 8,
};

export const FRAME_BUDGET_MS = 16.6667;

export const PERCENTILE_WEIGHTS = {
  p50: 0.4,
  p95: 0.35,
  p99: 0.25,
} as const;

export const MAX_SCORE = 1_000;

export interface MetricDefinition {
  readonly id: string;
  readonly category: BenchmarkCategory;
  readonly label: string;
  readonly unit: string;
  readonly weight: number;
  readonly halfPoint: number;
  readonly kind: "latency" | "frame-lateness" | "scalar";
}

export const METRIC_DEFINITIONS: readonly MetricDefinition[] = [
  {
    id: "typingCodeMs",
    category: "actions",
    label: "Typing latency (code)",
    unit: "ms",
    weight: 8,
    halfPoint: 16,
    kind: "latency",
  },
  {
    id: "typingLargeMs",
    category: "actions",
    label: "Typing latency (10 MB file)",
    unit: "ms",
    weight: 5,
    halfPoint: 16,
    kind: "latency",
  },
  {
    id: "typingMarkdownKeyMs",
    category: "actions",
    label: "Typing latency (Markdown Both - key)",
    unit: "ms",
    weight: 2.5,
    halfPoint: 16,
    kind: "latency",
  },
  {
    id: "typingMarkdownPreviewMs",
    category: "actions",
    label: "Typing latency (Markdown Both - preview)",
    unit: "ms",
    weight: 2.5,
    halfPoint: 50,
    kind: "latency",
  },
  {
    id: "scrollVerticalLateMs",
    category: "actions",
    label: "Vertical scroll frame lateness",
    unit: "ms",
    weight: 6,
    halfPoint: 8,
    kind: "frame-lateness",
  },
  {
    id: "scrollHorizontalLateMs",
    category: "actions",
    label: "Horizontal scroll frame lateness",
    unit: "ms",
    weight: 2,
    halfPoint: 8,
    kind: "frame-lateness",
  },
  {
    id: "switchFileMs",
    category: "actions",
    label: "File switch latency",
    unit: "ms",
    weight: 5.5,
    halfPoint: 50,
    kind: "latency",
  },
  {
    id: "fileTreeMs",
    category: "actions",
    label: "File tree expand & navigate",
    unit: "ms",
    weight: 4,
    halfPoint: 50,
    kind: "latency",
  },
  {
    id: "quickOpenMs",
    category: "actions",
    label: "Quick-open latency",
    unit: "ms",
    weight: 2,
    halfPoint: 100,
    kind: "latency",
  },
  {
    id: "folderSearchMs",
    category: "actions",
    label: "Folder text search latency",
    unit: "ms",
    weight: 2,
    halfPoint: 200,
    kind: "latency",
  },
  {
    id: "stashActionMs",
    category: "actions",
    label: "Stash open/filter/move/close",
    unit: "ms",
    weight: 1.5,
    halfPoint: 50,
    kind: "latency",
  },
  {
    id: "stashAnimationLateMs",
    category: "actions",
    label: "Stash animation frame lateness",
    unit: "ms",
    weight: 1.5,
    halfPoint: 8,
    kind: "frame-lateness",
  },
  {
    id: "resizeLateMs",
    category: "actions",
    label: "Split & window resize frame lateness",
    unit: "ms",
    weight: 2.5,
    halfPoint: 8,
    kind: "frame-lateness",
  },
  {
    id: "startupFileMs",
    category: "startup",
    label: "Startup time (single file)",
    unit: "ms",
    weight: 10,
    halfPoint: 1_000,
    kind: "scalar",
  },
  {
    id: "startupFolderMs",
    category: "startup",
    label: "Startup time (folder workspace)",
    unit: "ms",
    weight: 10,
    halfPoint: 1_200,
    kind: "scalar",
  },
  {
    id: "memoryStartupMib",
    category: "memory",
    label: "True memory after startup (PSS / Private WS)",
    unit: "MiB",
    weight: 8,
    halfPoint: 300,
    kind: "scalar",
  },
  {
    id: "memoryWorkloadMib",
    category: "memory",
    label: "True memory after 20-file workload (PSS / Private WS)",
    unit: "MiB",
    weight: 7,
    halfPoint: 450,
    kind: "scalar",
  },
  {
    id: "cpuIdleCorePct",
    category: "cpu",
    label: "Idle CPU (focused editor)",
    unit: "% core",
    weight: 5,
    halfPoint: 1,
    kind: "scalar",
  },
  {
    id: "cpuTypingMsPerKey",
    category: "cpu",
    label: "Active CPU per keystroke",
    unit: "ms/key",
    weight: 4,
    halfPoint: 30,
    kind: "scalar",
  },
  {
    id: "cpuScrollMsPerSec",
    category: "cpu",
    label: "Active CPU during scrolling",
    unit: "ms/s",
    weight: 3,
    halfPoint: 300,
    kind: "scalar",
  },
  {
    id: "diskTypingWriteBytesPerKey",
    category: "disk",
    label: "Disk bytes written per keystroke",
    unit: "B/key",
    weight: 3,
    halfPoint: 8_192,
    kind: "scalar",
  },
  {
    id: "diskTypingWriteSyscallsPerKey",
    category: "disk",
    label: "Write syscalls per keystroke",
    unit: "calls/key",
    weight: 2,
    halfPoint: 40,
    kind: "scalar",
  },
  {
    id: "diskTreeExpandSyscalls",
    category: "disk",
    label: "Read syscalls per folder expand",
    unit: "calls/expand",
    weight: 1.5,
    halfPoint: 200,
    kind: "scalar",
  },
  {
    id: "diskStartupReadSyscalls",
    category: "disk",
    label: "Startup read syscalls",
    unit: "calls",
    weight: 1,
    halfPoint: 2_000,
    kind: "scalar",
  },
  {
    id: "diskIdleWriteBytesPerMin",
    category: "disk",
    label: "Idle disk bytes written per minute",
    unit: "B/min",
    weight: 0.5,
    halfPoint: 65_536,
    kind: "scalar",
  },
];

export type MetricId =
  | "typingCodeMs"
  | "typingLargeMs"
  | "typingMarkdownKeyMs"
  | "typingMarkdownPreviewMs"
  | "scrollVerticalLateMs"
  | "scrollHorizontalLateMs"
  | "switchFileMs"
  | "fileTreeMs"
  | "quickOpenMs"
  | "folderSearchMs"
  | "stashActionMs"
  | "stashAnimationLateMs"
  | "resizeLateMs"
  | "startupFileMs"
  | "startupFolderMs"
  | "memoryStartupMib"
  | "memoryWorkloadMib"
  | "cpuIdleCorePct"
  | "cpuTypingMsPerKey"
  | "cpuScrollMsPerSec"
  | "diskTypingWriteBytesPerKey"
  | "diskTypingWriteSyscallsPerKey"
  | "diskTreeExpandSyscalls"
  | "diskStartupReadSyscalls"
  | "diskIdleWriteBytesPerMin";

export interface PercentileSummary {
  readonly count: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly mean: number;
}

export interface ProcessMemorySample {
  readonly pid: number;
  readonly name: string;
  readonly pssKiB: number;
  readonly ussKiB: number;
  readonly rssKiB: number;
  readonly privateCleanKiB: number;
  readonly privateDirtyKiB: number;
  readonly sharedCleanKiB: number;
  readonly sharedDirtyKiB: number;
}

export interface TreeMemorySnapshot {
  readonly platform: NodeJS.Platform;
  readonly metricName: "pss" | "privateWorkingSet" | "physFootprint";
  readonly trueMemoryMib: number;
  readonly ussMib: number;
  readonly rssMib: number;
  readonly processCount: number;
  readonly processes: readonly ProcessMemorySample[];
}

export interface ProcessCpuSample {
  readonly pid: number;
  readonly name: string;
  readonly cpuMs: number;
}

export interface TreeCpuSnapshot {
  readonly timestampMs: number;
  readonly totalCpuMs: number;
  readonly processes: readonly ProcessCpuSample[];
}

export interface ProcessIoSample {
  readonly pid: number;
  readonly name: string;
  readonly rchar: number;
  readonly wchar: number;
  readonly syscr: number;
  readonly syscw: number;
  readonly readBytes: number;
  readonly writeBytes: number;
  readonly cancelledWriteBytes: number;
}

export interface TreeIoSnapshot {
  readonly timestampMs: number;
  readonly rchar: number;
  readonly wchar: number;
  readonly syscr: number;
  readonly syscw: number;
  readonly readBytes: number;
  readonly writeBytes: number;
  readonly cancelledWriteBytes: number;
  readonly processes: readonly ProcessIoSample[];
}

export interface MetricMeasurement {
  readonly id: MetricId;
  readonly value: number;
  readonly distribution?: PercentileSummary | undefined;
  readonly samples?: readonly number[] | undefined;
  readonly failed?: boolean | undefined;
  readonly error?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

export interface ScoredMetric {
  readonly definition: MetricDefinition;
  readonly measurement: MetricMeasurement;
  readonly score: number;
  readonly weightedContribution: number;
}

export interface CategoryScore {
  readonly category: BenchmarkCategory;
  readonly weight: number;
  readonly score: number;
  readonly durationMs: number;
  readonly metrics: readonly ScoredMetric[];
  readonly diagnostics: Readonly<Record<string, unknown>>;
}

export interface BenchmarkEnvironment {
  readonly timestamp: string;
  readonly gitCommit: string;
  readonly gitDirty: boolean;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly osRelease: string;
  readonly cpuModel: string;
  readonly cpuCount: number;
  readonly totalMemoryMib: number;
  readonly loadAvg1m: number;
  readonly nodeVersion: string;
  readonly quick: boolean;
  readonly label?: string | undefined;
}

export interface BenchmarkReport {
  readonly schemaVersion: 1;
  readonly environment: BenchmarkEnvironment;
  readonly categoriesRun: readonly BenchmarkCategory[];
  readonly totalDurationMs: number;
  readonly overallScore: number | null;
  readonly partialWeightedScore: number;
  readonly categories: readonly CategoryScore[];
}
