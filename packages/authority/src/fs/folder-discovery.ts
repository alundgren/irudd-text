import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { DocumentUri } from "@irudd-text/core";
import { filePathToDocumentUri } from "./uri.ts";

const execFileAsync = promisify(execFile);
const MAX_DISCOVERY_BUFFER_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_FILES = 2_000;

export interface InspectedFolder {
  readonly rootPath: string;
  readonly rootUri: DocumentUri;
  readonly isGitRepo: boolean;
  readonly isWorktree: boolean;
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
        isWorktree: stats.isFile(),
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

export async function inspectFolder(folderPath: string): Promise<InspectedFolder> {
  const resolved = path.resolve(folderPath);
  const stats = await fs.stat(resolved);
  if (!stats.isDirectory()) {
    throw new Error(`Path is not a directory: ${resolved}`);
  }
  const gitStatus = await detectGitStatus(resolved);
  return {
    rootPath: resolved,
    rootUri: filePathToDocumentUri(resolved),
    isGitRepo: gitStatus.isGitRepo,
    isWorktree: gitStatus.isWorktree,
  };
}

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

function isMissingBinaryError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

export async function listFolderFiles(
  folderPath: string,
  options?: { readonly limit?: number | undefined },
): Promise<readonly string[]> {
  const inspected = await inspectFolder(folderPath);
  const limit = options?.limit ?? DEFAULT_MAX_FILES;

  if (inspected.isGitRepo) {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        {
          cwd: inspected.rootPath,
          maxBuffer: MAX_DISCOVERY_BUFFER_BYTES,
          windowsHide: true,
        },
      );
      return parseNullDelimitedList(stdout, limit);
    } catch (error) {
      if (!isMissingBinaryError(error)) {
        throw error;
      }
    }
  }

  try {
    const { stdout } = await execFileAsync("rg", ["--files", "--null"], {
      cwd: inspected.rootPath,
      maxBuffer: MAX_DISCOVERY_BUFFER_BYTES,
      windowsHide: true,
    });
    return parseNullDelimitedList(stdout, limit);
  } catch (error) {
    if (isMissingBinaryError(error)) {
      throw new Error("ripgrep (rg) is required on PATH for folder discovery.");
    }
    throw error;
  }
}
