import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { APP_NAME } from "./installation-files.ts";

const MAC_OPEN_COMMAND = "/usr/bin/open";
const MAC_SHELL_COMMAND = "/bin/sh";
const RELAUNCH_POLL_INTERVAL_MS = 50;
const RELAUNCH_MAX_WAIT_POLLS = 200;
const MILLISECONDS_PER_SECOND = 1_000;

const MAC_RELAUNCH_SCRIPT = [
  'parent_pid="$1"',
  'bundle_path="$2"',
  'open_command="$3"',
  'remaining_polls="$4"',
  'poll_interval="$5"',
  'while kill -0 "$parent_pid" 2>/dev/null; do',
  '  if [ "$remaining_polls" -le 0 ]; then',
  "    exit 1",
  "  fi",
  "  remaining_polls=$((remaining_polls - 1))",
  '  /bin/sleep "$poll_interval"',
  "done",
  "shift 5",
  'if [ "$#" -gt 0 ] && "$open_command" -n -a "$bundle_path" -- "$@"; then',
  "  exit 0",
  "fi",
  'exec "$open_command" -n -- "$bundle_path"',
].join("\n");

export type RelaunchTarget =
  | { readonly kind: "macBundle"; readonly bundlePath: string }
  | { readonly kind: "executable"; readonly executablePath: string };

export interface ScheduleMacBundleRelaunchOptions {
  readonly filePaths?: readonly string[] | undefined;
  readonly parentPid?: number | undefined;
  readonly openCommand?: string | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly maxWaitPolls?: number | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

export function relaunchTargetForApplication(
  applicationPath: string,
  platform?: "win32",
): RelaunchTarget {
  if (platform === "win32") {
    return {
      kind: "executable",
      executablePath: path.win32.join(applicationPath, `${APP_NAME}.exe`),
    };
  }
  return {
    kind: "macBundle",
    bundlePath: applicationPath,
  };
}

export function macBundleExecutablePath(bundlePath: string): string {
  return path.posix.join(bundlePath, "Contents/MacOS", APP_NAME);
}

export function macBundlePathOf(executablePath: string): string | undefined {
  const bundlePath = path.posix.resolve(executablePath, "../../..");
  return macBundleExecutablePath(bundlePath) === executablePath ? bundlePath : undefined;
}

function buildRelaunchEnvironment(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...baseEnv };
  delete environment["ELECTRON_RUN_AS_NODE"];
  return environment;
}

export function scheduleMacBundleRelaunch(
  bundlePath: string,
  options: ScheduleMacBundleRelaunchOptions = {},
): Promise<void> {
  if (!path.isAbsolute(bundlePath)) {
    return Promise.reject(new Error("Relaunch bundle path must be absolute."));
  }
  const parentPid = options.parentPid ?? process.pid;
  if (!Number.isInteger(parentPid) || parentPid <= 0) {
    return Promise.reject(new Error("Relaunch parent PID must be a positive integer."));
  }
  const pollIntervalMs = options.pollIntervalMs ?? RELAUNCH_POLL_INTERVAL_MS;
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
    return Promise.reject(new Error("Relaunch poll interval must be positive."));
  }
  const maxWaitPolls = options.maxWaitPolls ?? RELAUNCH_MAX_WAIT_POLLS;
  if (!Number.isInteger(maxWaitPolls) || maxWaitPolls < 0) {
    return Promise.reject(new Error("Relaunch poll limit must be a non-negative integer."));
  }
  const openCommand = options.openCommand ?? MAC_OPEN_COMMAND;
  const pollIntervalSeconds = String(pollIntervalMs / MILLISECONDS_PER_SECOND);

  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      MAC_SHELL_COMMAND,
      [
        "-c",
        MAC_RELAUNCH_SCRIPT,
        "irudd-text-relaunch",
        String(parentPid),
        bundlePath,
        openCommand,
        String(maxWaitPolls),
        pollIntervalSeconds,
        ...(options.filePaths ?? []),
      ],
      {
        cwd: os.tmpdir(),
        env: buildRelaunchEnvironment(options.env ?? process.env),
        detached: true,
        stdio: "ignore",
      },
    );
    child.once("error", reject);
    child.once("spawn", () => {
      child.removeListener("error", reject);
      child.unref();
      resolve();
    });
  });
}
