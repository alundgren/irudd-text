import { stat } from "node:fs/promises";
import path from "node:path";
import { waitForMacFolderPermission, type AuthorityIpcClient } from "@irudd-text/authority";
import * as Schema from "effect/Schema";

const AbsolutePathSchema = Schema.String.check(
  Schema.makeFilter((filePath) => path.isAbsolute(filePath)),
);
const LaunchDataSchema = Schema.Struct({ filePaths: Schema.Array(AbsolutePathSchema) });
const isLaunchData = Schema.is(LaunchDataSchema);

type LaunchData = typeof LaunchDataSchema.Type;

export function launchDataFrom(args: readonly string[], workingDirectory: string): LaunchData {
  return {
    filePaths: args
      .filter((arg) => arg !== "" && !arg.startsWith("-"))
      .map((arg) => path.resolve(workingDirectory, arg)),
  };
}

export function filePathsIn(launchData: unknown): readonly string[] {
  return isLaunchData(launchData) ? launchData.filePaths : [];
}

function problemWith(filePath: string, error: unknown, isTooLate: boolean): string {
  const name = path.basename(filePath) || filePath;
  if (isTooLate) {
    return `${name} took too long to open. Open it again.`;
  }
  const code = (error as { readonly code?: unknown } | null)?.code;
  if (code === "ENOENT") {
    return `${name} could not be found. It may have been moved or deleted.`;
  }
  return code === "EPERM" && process.platform === "darwin"
    ? `${name} could not be opened because irudd-text may not use its folder. Allow the folder in System Settings → Privacy & Security → Files & Folders.`
    : `${name} could not be opened. Check that it is a file you can read.`;
}

function beforeAbort<Result>(
  work: Promise<Result>,
  signal: AbortSignal | undefined,
): Promise<Result> {
  if (!signal) {
    return work;
  }
  const aborted = new Promise<never>((_resolve, reject) => {
    const giveUp = (): void => reject(new Error("Too late."));
    if (signal.aborted) {
      giveUp();
    } else {
      signal.addEventListener("abort", giveUp, { once: true });
    }
  });
  return Promise.race([work, aborted]);
}

async function requireReachable(filePath: string): Promise<void> {
  await stat(filePath);
  await waitForMacFolderPermission(path.dirname(filePath));
}

export async function openLaunchedFiles(
  client: Pick<AuthorityIpcClient, "call">,
  filePaths: readonly string[],
  reportProblem: (problem: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const problems: string[] = [];
  for (const filePath of filePaths) {
    try {
      signal?.throwIfAborted();
      await beforeAbort(requireReachable(filePath), signal);
      await beforeAbort(client.call("openFile", { path: filePath, activate: false }), signal);
      await client.call("openFile", { path: filePath });
    } catch (error) {
      problems.push(problemWith(filePath, error, signal?.aborted === true));
    }
  }
  if (problems.length > 0) {
    reportProblem(problems.join(" "));
  }
}
