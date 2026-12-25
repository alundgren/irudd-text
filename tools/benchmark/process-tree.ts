import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type {
  ProcessCpuSample,
  ProcessIoSample,
  ProcessMemorySample,
  TreeCpuSnapshot,
  TreeIoSnapshot,
  TreeMemorySnapshot,
} from "./types.contract.ts";

const runFile = promisify(execFile);

const KIB_PER_MIB = 1_024;
const BYTES_PER_KIB = 1_024;
const MS_PER_SECOND = 1_000;
const HUNDRED_NANOSECOND_UNITS_PER_MS = 10_000;
const DEFAULT_CLOCK_TICKS_PER_SECOND = 100;
const COMMAND_OUTPUT_LIMIT_BYTES = 64 * 1_024 * 1_024;
const PID_DIRECTORY = /^\d+$/;
const EXITED_PROCESS_STATES: readonly string[] = ["Z", "X", "x"];
const EXITED_PROCESS_ERROR_CODES: readonly unknown[] = ["ENOENT", "ESRCH"];

export interface TreeProcess {
  readonly pid: number;
  readonly name: string;
}

interface ProcessRow extends TreeProcess {
  readonly parentPid: number;
  readonly startedAtMs?: number | undefined;
}

type MemoryCounters = Omit<ProcessMemorySample, "pid" | "name">;
type IoCounters = Omit<ProcessIoSample, "pid" | "name">;

export interface ProcStat {
  readonly pid: number;
  readonly name: string;
  readonly state: string;
  readonly parentPid: number;
  readonly userTicks: number;
  readonly systemTicks: number;
}

export interface TreeCpuDelta {
  readonly elapsedMs: number;
  readonly totalCpuMs: number;
  readonly processes: readonly ProcessCpuSample[];
}

export interface TreeIoDelta extends IoCounters {
  readonly elapsedMs: number;
  readonly processes: readonly ProcessIoSample[];
}

interface PlatformReader {
  readonly memoryMetricName: TreeMemorySnapshot["metricName"];
  readonly listTree: (rootPid: number) => Promise<readonly TreeProcess[]>;
  readonly readMemory: (rootPid: number) => Promise<readonly ProcessMemorySample[]>;
  readonly readCpu: (rootPid: number) => Promise<readonly ProcessCpuSample[]>;
  readonly readIo: (rootPid: number) => Promise<readonly ProcessIoSample[]>;
}

function total(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

function rootExitedError(rootPid: number): Error {
  return new Error(`Root process ${rootPid} is not running, so its tree cannot be measured.`);
}

function isRealChild(child: ProcessRow, parent: ProcessRow): boolean {
  return (
    child.startedAtMs === undefined ||
    parent.startedAtMs === undefined ||
    child.startedAtMs >= parent.startedAtMs
  );
}

function treeRowsFrom<Row extends ProcessRow>(rows: readonly Row[], rootPid: number): Row[] {
  const root = rows.find(({ pid }) => pid === rootPid);
  if (root === undefined) {
    throw rootExitedError(rootPid);
  }
  const childrenByParent = Map.groupBy(rows, ({ parentPid }) => parentPid);
  const tree = new Set([root]);
  for (const parent of tree) {
    for (const child of childrenByParent.get(parent.pid) ?? []) {
      if (isRealChild(child, parent)) {
        tree.add(child);
      }
    }
  }
  return [...tree];
}

function mapIoCounters(valueOf: (field: keyof IoCounters) => number): IoCounters {
  return {
    rchar: valueOf("rchar"),
    wchar: valueOf("wchar"),
    syscr: valueOf("syscr"),
    syscw: valueOf("syscw"),
    readBytes: valueOf("readBytes"),
    writeBytes: valueOf("writeBytes"),
    cancelledWriteBytes: valueOf("cancelledWriteBytes"),
  };
}

function readLabelledNumbers(text: string): (label: string) => number {
  const numbers = new Map<string, number>();
  for (const [, label, value] of text.matchAll(/^(\w+):\s+(\d+)/gm)) {
    numbers.set(label!, Number(value));
  }
  return (label) => {
    const value = numbers.get(label);
    if (value === undefined) {
      throw new Error(`The /proc text has no ${label} value.`);
    }
    return value;
  };
}

export function parseSmapsRollup(text: string): MemoryCounters {
  const read = readLabelledNumbers(text);
  const privateCleanKiB = read("Private_Clean");
  const privateDirtyKiB = read("Private_Dirty");
  return {
    pssKiB: read("Pss"),
    ussKiB: privateCleanKiB + privateDirtyKiB,
    rssKiB: read("Rss"),
    privateCleanKiB,
    privateDirtyKiB,
    sharedCleanKiB: read("Shared_Clean"),
    sharedDirtyKiB: read("Shared_Dirty"),
  };
}

export function parseProcIo(text: string): IoCounters {
  const read = readLabelledNumbers(text);
  return {
    rchar: read("rchar"),
    wchar: read("wchar"),
    syscr: read("syscr"),
    syscw: read("syscw"),
    readBytes: read("read_bytes"),
    writeBytes: read("write_bytes"),
    cancelledWriteBytes: read("cancelled_write_bytes"),
  };
}

export function parseProcStat(text: string): ProcStat {
  const nameStart = text.indexOf("(");
  const nameEnd = text.lastIndexOf(")");
  const fieldsAfterName = text
    .slice(nameEnd + 1)
    .trim()
    .split(/\s+/);
  const [state, parentPid, , , , , , , , , , userTicks, systemTicks] = fieldsAfterName;
  if (nameStart < 0 || nameEnd < nameStart || !state || systemTicks === undefined) {
    throw new Error("The /proc stat text is incomplete.");
  }
  return {
    pid: Number(text.slice(0, nameStart)),
    name: text.slice(nameStart + 1, nameEnd),
    state,
    parentPid: Number(parentPid),
    userTicks: Number(userTicks),
    systemTicks: Number(systemTicks),
  };
}

function readProcFile(pid: number, fileName: string): Promise<string> {
  return fs.readFile(`/proc/${pid}/${fileName}`, "utf8");
}

function isExitedProcessError(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && EXITED_PROCESS_ERROR_CODES.includes(error.code)
  );
}

async function hasExited(pid: number): Promise<boolean> {
  try {
    const { state } = parseProcStat(await readProcFile(pid, "stat"));
    return EXITED_PROCESS_STATES.includes(state);
  } catch (error) {
    if (isExitedProcessError(error)) {
      return true;
    }
    throw error;
  }
}

async function readProcFileUnlessExited(
  pid: number,
  fileName: string,
): Promise<string | undefined> {
  try {
    return await readProcFile(pid, fileName);
  } catch (error) {
    if (isExitedProcessError(error) || (await hasExited(pid))) {
      return undefined;
    }
    throw error;
  }
}

export function describeProcess(name: string, commandLine: string): string {
  const type = /--type=([\w-]+)/.exec(commandLine)?.[1];
  const service = /--utility-sub-type=(?:\w+\.)*(\w+)/.exec(commandLine)?.[1];
  const role = service ?? type;
  return role === undefined ? name : `${name} (${role})`;
}

async function readLinuxTree(rootPid: number): Promise<readonly ProcStat[]> {
  const entries = await fs.readdir("/proc");
  const statTexts = await Promise.all(
    entries
      .filter((entry) => PID_DIRECTORY.test(entry))
      .map((entry) => readProcFileUnlessExited(Number(entry), "stat")),
  );
  const running = statTexts
    .filter((text) => text !== undefined)
    .map(parseProcStat)
    .filter(({ state }) => !EXITED_PROCESS_STATES.includes(state));
  return Promise.all(
    treeRowsFrom(running, rootPid).map(async (row) => {
      const commandLine = await readProcFileUnlessExited(row.pid, "cmdline");
      return { ...row, name: describeProcess(row.name, commandLine ?? "") };
    }),
  );
}

async function readLinuxTreeFiles<Counters>(
  rootPid: number,
  fileName: string,
  parse: (text: string) => Counters,
): Promise<readonly (TreeProcess & Counters)[]> {
  const tree = await readLinuxTree(rootPid);
  const samples = await Promise.all(
    tree.map(async ({ pid, name }) => {
      const text = await readProcFileUnlessExited(pid, fileName);
      if (text !== undefined) {
        return [{ pid, name, ...parse(text) }];
      }
      if (pid === rootPid) {
        throw rootExitedError(rootPid);
      }
      return [];
    }),
  );
  return samples.flat();
}

let clockTicksPerSecond: Promise<number> | undefined;

async function askForClockTicksPerSecond(): Promise<number> {
  try {
    const { stdout } = await runFile("getconf", ["CLK_TCK"]);
    return Number.parseInt(stdout, 10) || DEFAULT_CLOCK_TICKS_PER_SECOND;
  } catch {
    return DEFAULT_CLOCK_TICKS_PER_SECOND;
  }
}

function readClockTicksPerSecond(): Promise<number> {
  clockTicksPerSecond ??= askForClockTicksPerSecond();
  return clockTicksPerSecond;
}

const LINUX_READER: PlatformReader = {
  memoryMetricName: "pss",
  listTree: readLinuxTree,
  readMemory: (rootPid) => readLinuxTreeFiles(rootPid, "smaps_rollup", parseSmapsRollup),
  readCpu: async (rootPid) => {
    const ticksPerSecond = await readClockTicksPerSecond();
    const tree = await readLinuxTree(rootPid);
    return tree.map(({ pid, name, userTicks, systemTicks }) => ({
      pid,
      name,
      cpuMs: ((userTicks + systemTicks) * MS_PER_SECOND) / ticksPerSecond,
    }));
  },
  readIo: (rootPid) => readLinuxTreeFiles(rootPid, "io", parseProcIo),
};

const WINDOWS_PROCESS_QUERY = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$rows = Get-CimInstance Win32_Process | ForEach-Object {
  [pscustomobject]@{
    pid = $_.ProcessId
    parentPid = $_.ParentProcessId
    name = $_.Name
    commandLine = [string]$_.CommandLine
    startedAtMs = $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 })
    cpuUnits = $_.KernelModeTime + $_.UserModeTime
    workingSetBytes = $_.WorkingSetSize
    readOperations = $_.ReadOperationCount
    writeOperations = $_.WriteOperationCount
    readBytes = $_.ReadTransferCount
    writeBytes = $_.WriteTransferCount
  }
}
ConvertTo-Json -Compress -InputObject @($rows)
`;

const WINDOWS_PRIVATE_WORKING_SET_QUERY = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$rows = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | ForEach-Object {
  [pscustomobject]@{ pid = $_.IDProcess; privateWorkingSetBytes = $_.WorkingSetPrivate }
}
ConvertTo-Json -Compress -InputObject @($rows)
`;

interface WindowsRow extends ProcessRow {
  readonly cpuMs: number;
  readonly workingSetKiB: number;
  readonly io: IoCounters;
}

interface JsonRow {
  readonly number: (field: string) => number;
  readonly text: (field: string) => string;
}

function readJsonRow(row: unknown): JsonRow {
  const fields = new Map<string, unknown>(Object.entries(row ?? {}));
  return {
    number: (field) => {
      const value = fields.get(field);
      if (typeof value !== "number") {
        throw new Error(`PowerShell returned no number for ${field}.`);
      }
      return value;
    },
    text: (field) => {
      const value = fields.get(field);
      return typeof value === "string" ? value : "";
    },
  };
}

async function queryPowerShell(script: string): Promise<readonly JsonRow[]> {
  const { stdout } = await runFile(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { maxBuffer: COMMAND_OUTPUT_LIMIT_BYTES, windowsHide: true },
  );
  const rows: unknown = JSON.parse(stdout);
  if (!Array.isArray(rows)) {
    throw new Error("PowerShell did not return a list of processes.");
  }
  return rows.map(readJsonRow);
}

async function readWindowsTree(rootPid: number): Promise<readonly WindowsRow[]> {
  const rows = await queryPowerShell(WINDOWS_PROCESS_QUERY);
  const processes = rows.map(({ number, text }) => ({
    pid: number("pid"),
    parentPid: number("parentPid"),
    name: describeProcess(text("name"), text("commandLine")),
    startedAtMs: number("startedAtMs"),
    cpuMs: number("cpuUnits") / HUNDRED_NANOSECOND_UNITS_PER_MS,
    workingSetKiB: number("workingSetBytes") / BYTES_PER_KIB,
    io: {
      rchar: number("readBytes"),
      wchar: number("writeBytes"),
      syscr: number("readOperations"),
      syscw: number("writeOperations"),
      readBytes: number("readBytes"),
      writeBytes: number("writeBytes"),
      cancelledWriteBytes: 0,
    },
  }));
  return treeRowsFrom(processes, rootPid);
}

function memoryWithoutPageBreakdown(privateKiB: number, rssKiB: number): MemoryCounters {
  return {
    pssKiB: privateKiB,
    ussKiB: privateKiB,
    rssKiB,
    privateCleanKiB: 0,
    privateDirtyKiB: privateKiB,
    sharedCleanKiB: Math.max(0, rssKiB - privateKiB),
    sharedDirtyKiB: 0,
  };
}

async function readWindowsMemory(rootPid: number): Promise<readonly ProcessMemorySample[]> {
  const tree = await readWindowsTree(rootPid);
  const rows = await queryPowerShell(WINDOWS_PRIVATE_WORKING_SET_QUERY);
  const privateKiBByPid = new Map(
    rows.map(({ number }) => [number("pid"), number("privateWorkingSetBytes") / BYTES_PER_KIB]),
  );
  if (!privateKiBByPid.has(rootPid)) {
    throw rootExitedError(rootPid);
  }
  return tree.flatMap(({ pid, name, workingSetKiB }) => {
    const privateKiB = privateKiBByPid.get(pid);
    return privateKiB === undefined
      ? []
      : [{ pid, name, ...memoryWithoutPageBreakdown(privateKiB, workingSetKiB) }];
  });
}

const WINDOWS_READER: PlatformReader = {
  memoryMetricName: "privateWorkingSet",
  listTree: readWindowsTree,
  readMemory: readWindowsMemory,
  readCpu: readWindowsTree,
  readIo: async (rootPid) =>
    (await readWindowsTree(rootPid)).map(({ pid, name, io }) => ({ pid, name, ...io })),
};

export interface PsRow extends ProcessRow {
  readonly rssKiB: number;
  readonly cpuMs: number;
}

const PS_COLUMNS = "pid=,ppid=,state=,rss=,time=,comm=";
const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(?:(\d+)-)?([\d:.]+)\s+(.+?)\s*$/gm;
const HOURS_PER_DAY = 24;
const SIXTY = 60;

function clockTextToMs(days: string | undefined, clock: string): number {
  const seconds = clock.split(":").reduce((sum, part) => sum * SIXTY + Number(part), 0);
  return (Number(days ?? 0) * HOURS_PER_DAY * SIXTY * SIXTY + seconds) * MS_PER_SECOND;
}

export function parsePsRows(text: string): readonly PsRow[] {
  return [...text.matchAll(PS_LINE)]
    .filter(([, , , state]) => !state!.startsWith("Z"))
    .map(([, pid, parentPid, , rssKiB, days, clock, command]) => ({
      pid: Number(pid),
      parentPid: Number(parentPid),
      name: path.posix.basename(command!),
      rssKiB: Number(rssKiB),
      cpuMs: clockTextToMs(days, clock!),
    }));
}

async function readMacTree(rootPid: number): Promise<readonly PsRow[]> {
  const { stdout } = await runFile("ps", ["-axo", PS_COLUMNS], {
    maxBuffer: COMMAND_OUTPUT_LIMIT_BYTES,
    env: { ...process.env, LC_ALL: "C" },
  });
  return treeRowsFrom(parsePsRows(stdout), rootPid);
}

const KIB_PER_FOOTPRINT_UNIT: Readonly<Record<string, number>> = {
  B: 1 / BYTES_PER_KIB,
  KB: 1,
  KIB: 1,
  MB: KIB_PER_MIB,
  MIB: KIB_PER_MIB,
  GB: KIB_PER_MIB * KIB_PER_MIB,
  GIB: KIB_PER_MIB * KIB_PER_MIB,
};

export function parseFootprintKiB(text: string): number | undefined {
  const [, amount, unit] = /footprint:\s+([\d.]+)\s*([KMG]i?B|B)\b/i.exec(text) ?? [];
  const kibPerUnit = KIB_PER_FOOTPRINT_UNIT[unit?.toUpperCase() ?? ""];
  return kibPerUnit === undefined ? undefined : Number(amount) * kibPerUnit;
}

async function readFootprintKiB(pid: number): Promise<number | undefined> {
  try {
    const { stdout } = await runFile("footprint", [String(pid)], {
      maxBuffer: COMMAND_OUTPUT_LIMIT_BYTES,
    });
    return parseFootprintKiB(stdout);
  } catch {
    return undefined;
  }
}

async function readMacMemory(rootPid: number): Promise<readonly ProcessMemorySample[]> {
  const tree = await readMacTree(rootPid);
  return Promise.all(
    tree.map(async ({ pid, name, rssKiB }) => {
      const footprintKiB = await readFootprintKiB(pid);
      return {
        pid,
        name: footprintKiB === undefined ? `${name} [RSS only]` : name,
        ...memoryWithoutPageBreakdown(footprintKiB ?? rssKiB, rssKiB),
      };
    }),
  );
}

const MAC_READER: PlatformReader = {
  memoryMetricName: "physFootprint",
  listTree: readMacTree,
  readMemory: readMacMemory,
  readCpu: readMacTree,
  readIo: async (rootPid) =>
    (await readMacTree(rootPid)).map(({ pid, name }) => ({
      pid,
      name,
      ...mapIoCounters(() => Number.NaN),
    })),
};

function platformReader(): PlatformReader {
  if (process.platform === "linux") {
    return LINUX_READER;
  }
  if (process.platform === "win32") {
    return WINDOWS_READER;
  }
  if (process.platform === "darwin") {
    return MAC_READER;
  }
  throw new Error(`Process measurements are not supported on ${process.platform}.`);
}

export async function listProcessTree(rootPid: number): Promise<readonly TreeProcess[]> {
  const tree = await platformReader().listTree(rootPid);
  return tree.map(({ pid, name }) => ({ pid, name }));
}

export async function sampleTreeMemory(rootPid: number): Promise<TreeMemorySnapshot> {
  const reader = platformReader();
  const processes = await reader.readMemory(rootPid);
  return {
    platform: process.platform,
    metricName: reader.memoryMetricName,
    trueMemoryMib: total(processes.map(({ pssKiB }) => pssKiB)) / KIB_PER_MIB,
    ussMib: total(processes.map(({ ussKiB }) => ussKiB)) / KIB_PER_MIB,
    rssMib: total(processes.map(({ rssKiB }) => rssKiB)) / KIB_PER_MIB,
    processCount: processes.length,
    processes,
  };
}

export async function sampleTreeCpu(rootPid: number): Promise<TreeCpuSnapshot> {
  const samples = await platformReader().readCpu(rootPid);
  const timestampMs = performance.now();
  const processes = samples.map(({ pid, name, cpuMs }) => ({ pid, name, cpuMs }));
  return { timestampMs, totalCpuMs: total(processes.map(({ cpuMs }) => cpuMs)), processes };
}

export async function sampleTreeIo(rootPid: number): Promise<TreeIoSnapshot> {
  const processes = await platformReader().readIo(rootPid);
  const timestampMs = performance.now();
  return {
    timestampMs,
    ...mapIoCounters((field) => total(processes.map((sample) => sample[field]))),
    processes,
  };
}

function requireSameRoot(
  before: { readonly processes: readonly TreeProcess[] },
  after: { readonly processes: readonly TreeProcess[] },
): void {
  const rootPid = before.processes[0]?.pid;
  if (rootPid === undefined) {
    throw new Error("The first sample contains no processes.");
  }
  if (after.processes[0]?.pid !== rootPid) {
    throw rootExitedError(rootPid);
  }
}

export function diffCpu(before: TreeCpuSnapshot, after: TreeCpuSnapshot): TreeCpuDelta {
  requireSameRoot(before, after);
  const cpuMsBefore = new Map(before.processes.map(({ pid, cpuMs }) => [pid, cpuMs]));
  const processes = after.processes.map(({ pid, name, cpuMs }) => ({
    pid,
    name,
    cpuMs: Math.max(0, cpuMs - (cpuMsBefore.get(pid) ?? 0)),
  }));
  return {
    elapsedMs: after.timestampMs - before.timestampMs,
    totalCpuMs: total(processes.map(({ cpuMs }) => cpuMs)),
    processes,
  };
}

function withoutCountsInheritedFromExitedChildren(gained: number, exited: number): number {
  return exited > gained ? gained : gained - exited;
}

export function diffIo(before: TreeIoSnapshot, after: TreeIoSnapshot): TreeIoDelta {
  requireSameRoot(before, after);
  const samplesBefore = new Map(before.processes.map((sample) => [sample.pid, sample]));
  const pidsAfter = new Set(after.processes.map(({ pid }) => pid));
  const exitedSamples = before.processes.filter(({ pid }) => !pidsAfter.has(pid));
  const processes = after.processes.map((sample) => ({
    pid: sample.pid,
    name: sample.name,
    ...mapIoCounters((field) =>
      Math.max(0, sample[field] - (samplesBefore.get(sample.pid)?.[field] ?? 0)),
    ),
  }));
  return {
    elapsedMs: after.timestampMs - before.timestampMs,
    ...mapIoCounters((field) =>
      withoutCountsInheritedFromExitedChildren(
        total(processes.map((sample) => sample[field])),
        total(exitedSamples.map((sample) => sample[field])),
      ),
    ),
    processes,
  };
}
