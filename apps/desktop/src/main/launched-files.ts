import path from "node:path";
import type { AuthorityIpcClient } from "@irudd-text/authority";
import * as Schema from "effect/Schema";

const LaunchDataSchema = Schema.Struct({ filePaths: Schema.Array(Schema.String) });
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

function problemWith(filePath: string, error: unknown): string {
  const name = path.basename(filePath);
  return (error as { readonly code?: unknown } | null)?.code === "file_not_found"
    ? `${name} could not be found. It may have been moved or deleted.`
    : `${name} could not be opened. Check that it is a file you can read.`;
}

export async function openLaunchedFiles(
  client: Pick<AuthorityIpcClient, "call">,
  filePaths: readonly string[],
  reportProblem: (problem: string) => void,
): Promise<void> {
  for (const filePath of filePaths) {
    try {
      await client.call("openFile", { path: filePath });
    } catch (error) {
      reportProblem(problemWith(filePath, error));
    }
  }
}
