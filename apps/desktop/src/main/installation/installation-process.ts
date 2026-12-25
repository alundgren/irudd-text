import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

const OUTPUT_TAIL_LIMIT = 16_000;
const FORCE_KILL_DELAY_MS = 2_000;

export function windowsPowerShell(): string {
  return path.join(
    process.env["SystemRoot"] ?? "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
}

function buildCommandEnvironment(overrides: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    ...overrides,
    GIT_TERMINAL_PROMPT: "0",
  };
  delete environment["ELECTRON_RUN_AS_NODE"];
  return environment;
}

function killUnixProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      throw error;
    }
  }
}

function killWindowsProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const killer = spawn(
      path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32/taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
      { stdio: "ignore", windowsHide: true },
    );
    killer.once("error", () => {
      child.kill();
      resolve();
    });
    killer.once("close", () => resolve());
  });
}

export function runInstallationCommand(
  command: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly signal: AbortSignal;
    readonly env?: NodeJS.ProcessEnv | undefined;
    readonly onOutput?: ((output: string) => void) | undefined;
  },
): Promise<string> {
  options.signal.throwIfAborted();
  return new Promise((done, fail) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: buildCommandEnvironment(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let output = "";
    let windowsTermination: Promise<void> | undefined;
    let forceKill: ReturnType<typeof setTimeout> | undefined;

    const receive = (chunk: string): void => {
      output = (output + stripVTControlCharacters(chunk)).slice(-OUTPUT_TAIL_LIMIT);
      options.onOutput?.(output);
    };
    child.stdout.setEncoding("utf8").on("data", receive);
    child.stderr.setEncoding("utf8").on("data", receive);

    const abort = (): void => {
      if (process.platform === "win32") {
        windowsTermination = killWindowsProcessTree(child);
        return;
      }
      if (child.pid) {
        const pid = child.pid;
        killUnixProcessGroup(pid, "SIGTERM");
        forceKill = setTimeout(() => killUnixProcessGroup(pid, "SIGKILL"), FORCE_KILL_DELAY_MS);
        forceKill.unref();
      }
    };

    options.signal.addEventListener("abort", abort, { once: true });
    child.once("error", fail);
    child.once("close", (code) => {
      void Promise.resolve(windowsTermination).then(() => {
        options.signal.removeEventListener("abort", abort);
        if (forceKill) {
          clearTimeout(forceKill);
        }
        if (options.signal.aborted) {
          fail(new Error("The operation was canceled or timed out."));
        } else if (code !== 0) {
          fail(new Error(output.trim() || "The installation command could not run."));
        } else {
          done(output.trim());
        }
      });
    });
  });
}
