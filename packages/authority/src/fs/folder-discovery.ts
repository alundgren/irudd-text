import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import type { DocumentUri } from "@irudd-text/core";
import { AuthorityError, toFileError } from "../authority-error.ts";
import { canonicalizeFilePath, filePathToDocumentUri } from "./uri.ts";

const execFileAsync = promisify(execFile);
const MAX_DISCOVERY_BUFFER_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_FILES = 2_000;
const MAX_ALLOWED_LIMIT = 50_000;

export interface InspectedFolder {
  readonly rootPath: string;
  readonly rootUri: DocumentUri;
  readonly isGitRepo: boolean;
  readonly isWorktree: boolean;
}

async function isWorktreeGitFile(gitFilePath: string): Promise<boolean> {
  try {
    const content = await fs.readFile(gitFilePath, "utf8");
    const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
    const match = /^gitdir:\s*(.+)$/i.exec(firstLine.trim());
    if (!match) {
      return false;
    }
    const normalizedTarget = match[1]!.replace(/\\/g, "/");
    return (
      normalizedTarget.includes("/.git/worktrees/") || normalizedTarget.includes("/worktrees/")
    );
  } catch {
    return false;
  }
}

async function detectGitStatus(
  directoryPath: string,
): Promise<{ readonly isGitRepo: boolean; readonly isWorktree: boolean }> {
  let current = directoryPath;
  while (true) {
    const gitMarker = path.join(current, ".git");
    try {
      const stats = await fs.lstat(gitMarker);
      return {
        isGitRepo: true,
        isWorktree: stats.isFile() ? await isWorktreeGitFile(gitMarker) : false,
      };
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return { isGitRepo: false, isWorktree: false };
      }
      current = parent;
    }
  }
}

export const inspectFolder = Effect.fnUntraced(function* (
  folderPath: string,
): Effect.fn.Return<InspectedFolder, AuthorityError> {
  if (!path.isAbsolute(folderPath)) {
    return yield* new AuthorityError({
      code: "invalid_target",
      message: `Folder path must be absolute: ${folderPath}`,
    });
  }
  const resolved = canonicalizeFilePath(folderPath);
  const stats = yield* Effect.tryPromise({ try: () => fs.stat(resolved), catch: toFileError });
  if (!stats.isDirectory()) {
    return yield* new AuthorityError({
      code: "invalid_target",
      message: `Path is not a directory: ${resolved}`,
    });
  }
  const gitStatus = yield* Effect.promise(() => detectGitStatus(resolved));
  return {
    rootPath: resolved,
    rootUri: filePathToDocumentUri(resolved),
    isGitRepo: gitStatus.isGitRepo,
    isWorktree: gitStatus.isWorktree,
  };
});

function parseNullDelimitedList(stdout: string, limit: number): readonly string[] {
  const entries: string[] = [];
  for (const part of stdout.split("\0")) {
    if (part.length === 0) {
      continue;
    }
    entries.push(part.replace(/\\/g, "/"));
    if (entries.length >= limit) {
      break;
    }
  }
  return entries;
}

function getErrorCode(error: unknown): string | number | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" || typeof code === "number" ? code : undefined;
}

function normalizeLimit(limit?: number): Effect.Effect<number, AuthorityError> {
  if (limit === undefined) {
    return Effect.succeed(DEFAULT_MAX_FILES);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ALLOWED_LIMIT) {
    return Effect.fail(
      new AuthorityError({
        code: "invalid_target",
        message: `limit must be an integer between 1 and ${MAX_ALLOWED_LIMIT}.`,
      }),
    );
  }
  return Effect.succeed(limit);
}

function runListingTool(
  command: string,
  args: readonly string[],
  cwd: string,
): Effect.Effect<string, unknown> {
  return Effect.tryPromise({
    try: async (signal) => {
      const { stdout } = await execFileAsync(command, args, {
        cwd,
        maxBuffer: MAX_DISCOVERY_BUFFER_BYTES,
        windowsHide: true,
        signal,
      });
      return stdout;
    },
    catch: (error) => error,
  });
}

function listWithRipgrep(rootPath: string): Effect.Effect<string, AuthorityError> {
  return runListingTool("rg", ["--files", "--null"], rootPath).pipe(
    Effect.catchIf(
      (error) => getErrorCode(error) === 1,
      () => Effect.succeed(""),
    ),
    Effect.mapError((error) =>
      getErrorCode(error) === "ENOENT"
        ? new AuthorityError({
            code: "missing_tool",
            message: "ripgrep (rg) is required on PATH for folder discovery.",
          })
        : toFileError(error),
    ),
  );
}

function listWithGit(rootPath: string): Effect.Effect<string, AuthorityError> {
  return runListingTool(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    rootPath,
  ).pipe(
    Effect.catchIf(
      (error) => getErrorCode(error) === "ENOENT",
      () => listWithRipgrep(rootPath),
    ),
    Effect.mapError(toFileError),
  );
}

export const listFolderFiles = Effect.fnUntraced(function* (
  folderPath: string,
  options?: { readonly limit?: number | undefined },
): Effect.fn.Return<readonly string[], AuthorityError> {
  const { rootPath, isGitRepo } = yield* inspectFolder(folderPath);
  const limit = yield* normalizeLimit(options?.limit);
  const stdout = yield* isGitRepo ? listWithGit(rootPath) : listWithRipgrep(rootPath);
  return parseNullDelimitedList(stdout, limit);
});
