import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { DocumentUri } from "@irudd-text/core";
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

export async function inspectFolder(folderPath: string): Promise<InspectedFolder> {
  if (!path.isAbsolute(folderPath)) {
    throw new Error(`Folder path must be absolute: ${folderPath}`);
  }
  const resolved = canonicalizeFilePath(folderPath);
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

function getErrorCode(error: unknown): string | number | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" || typeof code === "number" ? code : undefined;
}

function normalizeLimit(limit?: number): number {
  if (limit === undefined) {
    return DEFAULT_MAX_FILES;
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ALLOWED_LIMIT) {
    throw new Error(`limit must be an integer between 1 and ${MAX_ALLOWED_LIMIT}.`);
  }
  return limit;
}

export async function listFolderFiles(
  folderPath: string,
  options?: { readonly limit?: number | undefined },
): Promise<readonly string[]> {
  const inspected = await inspectFolder(folderPath);
  const limit = normalizeLimit(options?.limit);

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
      if (getErrorCode(error) !== "ENOENT") {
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
    const code = getErrorCode(error);
    if (code === "ENOENT") {
      throw new Error("ripgrep (rg) is required on PATH for folder discovery.");
    }
    if (code === 1) {
      return [];
    }
    throw error;
  }
}
