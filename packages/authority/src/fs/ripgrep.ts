import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as Effect from "effect/Effect";
import { AuthorityError, toFileError } from "../authority-error.ts";

const RIPGREP_FAILED_EXIT_CODE = 2;

let cachedRipgrepCommand:
  | { readonly pathEnv: string | undefined; readonly command: string }
  | undefined;

function normalizePathDir(rawDir: string): string {
  const trimmed = rawDir.trim();
  if (process.platform === "win32" && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function isExecutableFile(candidate: string): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) {
      return false;
    }
    if (process.platform !== "win32") {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function resolveRipgrepCommand(): string {
  const pathEnv = process.env["PATH"] ?? process.env["Path"];
  if (cachedRipgrepCommand && cachedRipgrepCommand.pathEnv === pathEnv) {
    return cachedRipgrepCommand.command;
  }
  const binaryName = process.platform === "win32" ? "rg.exe" : "rg";
  let resolved = "rg";
  if (pathEnv) {
    for (const rawDir of pathEnv.split(path.delimiter)) {
      const dir = normalizePathDir(rawDir);
      if (dir.length === 0 || !path.isAbsolute(dir)) {
        continue;
      }
      const candidate = path.join(dir, binaryName);
      if (isExecutableFile(candidate)) {
        resolved = candidate;
        break;
      }
    }
  }
  cachedRipgrepCommand = { pathEnv, command: resolved };
  return resolved;
}

export interface RipgrepRun {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly onLine: (line: string) => "continue" | "stop";
}

function spawnRipgrepAttempt(
  command: string,
  run: RipgrepRun,
  canRetryOnMissing: boolean,
): Effect.Effect<void, AuthorityError> {
  return Effect.callback<void, AuthorityError>((resume) => {
    const child = spawn(command, ["--no-config", ...run.args], {
      cwd: run.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stopped = false;
    let receivedOutput = false;
    let errorText = "";

    let unfinishedLine: string[] = [];
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      const [first = "", ...rest] = chunk.split("\n");
      unfinishedLine.push(first);
      for (const next of rest) {
        const line = unfinishedLine.join("");
        unfinishedLine = [next];
        if (stopped) {
          return;
        }
        receivedOutput = true;
        if (run.onLine(line) === "stop") {
          stopped = true;
          child.kill();
        }
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      errorText += chunk;
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      cachedRipgrepCommand = undefined;
      if (error.code === "ENOENT" && canRetryOnMissing) {
        resume(spawnRipgrepAttempt(resolveRipgrepCommand(), run, false));
        return;
      }
      resume(
        Effect.fail(
          error.code === "ENOENT"
            ? new AuthorityError({
                code: "missing_tool",
                message: "ripgrep (rg) is required on PATH to search a folder.",
              })
            : toFileError(error),
        ),
      );
    });
    child.once("close", (exitCode) => {
      const failed = exitCode === RIPGREP_FAILED_EXIT_CODE && !receivedOutput;
      resume(
        failed
          ? Effect.fail(new AuthorityError({ code: "invalid_search", message: errorText.trim() }))
          : Effect.void,
      );
    });

    return Effect.sync(() => {
      stopped = true;
      child.kill();
    });
  });
}

export function runRipgrep(run: RipgrepRun): Effect.Effect<void, AuthorityError> {
  const command = resolveRipgrepCommand();
  return spawnRipgrepAttempt(command, run, command !== "rg");
}
