import { spawn } from "node:child_process";
import * as Effect from "effect/Effect";
import { AuthorityError, toFileError } from "../authority-error.ts";

const RIPGREP_FAILED_EXIT_CODE = 2;

export interface RipgrepRun {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly input?: string | undefined;
  readonly onLine: (line: string) => "continue" | "stop";
}

export function runRipgrep(run: RipgrepRun): Effect.Effect<void, AuthorityError> {
  return Effect.callback<void, AuthorityError>((resume) => {
    const child = spawn("rg", ["--no-config", ...run.args], { cwd: run.cwd, windowsHide: true });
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
    child.stdin.on("error", () => undefined);
    child.stdin.end(run.input ?? "");

    return Effect.sync(() => {
      stopped = true;
      child.kill();
    });
  });
}
