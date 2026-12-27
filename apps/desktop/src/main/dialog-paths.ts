import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { documentUriToFilePath, type EditorStateSnapshot } from "@irudd-text/authority";

export type DialogKind = "openFolder" | "openFile" | "saveFile";

export interface DialogPathContext {
  readonly kind: DialogKind;
  readonly state:
    | Pick<EditorStateSnapshot, "folders" | "buffers" | "activeUri" | "arrangement">
    | undefined;
  readonly lastFileDirectory?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly isDirectory?: ((dirPath: string) => Promise<boolean>) | undefined;
}

function samePath(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function folderDialogStartFor(folderPath: string, homeDir: string): string {
  const resolved = path.resolve(folderPath);
  if (samePath(resolved, homeDir)) {
    return resolved;
  }
  return path.dirname(resolved);
}

function recentFolderPaths(state: DialogPathContext["state"]): readonly string[] {
  if (!state || state.folders.length === 0) {
    return [];
  }
  const activeFolderId = state.arrangement?.folderId ?? undefined;
  const sorted = [...state.folders].sort((left, right) => right.openedAtMs - left.openedAtMs);
  if (activeFolderId === undefined) {
    return sorted.map((folder) => folder.rootPath);
  }
  const active = sorted.find((folder) => folder.folderId === activeFolderId);
  const others = sorted.filter((folder) => folder.folderId !== activeFolderId);
  return active
    ? [active.rootPath, ...others.map((folder) => folder.rootPath)]
    : others.map((folder) => folder.rootPath);
}

function activeFileDirectory(state: DialogPathContext["state"]): string | undefined {
  if (!state?.activeUri) {
    return undefined;
  }
  const filePath = documentUriToFilePath(state.activeUri);
  return filePath === undefined ? undefined : path.dirname(filePath);
}

function openBufferDirectories(state: DialogPathContext["state"]): readonly string[] {
  if (!state) {
    return [];
  }
  const directories: string[] = [];
  for (const buffer of state.buffers) {
    const filePath = documentUriToFilePath(buffer.uri);
    if (filePath !== undefined) {
      directories.push(path.dirname(filePath));
    }
  }
  return directories;
}

function candidateDirectories(
  kind: DialogKind,
  state: DialogPathContext["state"],
  lastFileDirectory: string | undefined,
  homeDir: string,
): readonly string[] {
  const folders = recentFolderPaths(state);
  const activeDir = activeFileDirectory(state);
  const bufferDirs = openBufferDirectories(state);
  const raw: (string | undefined)[] =
    kind === "openFolder"
      ? [
          ...folders.map((folderPath) => folderDialogStartFor(folderPath, homeDir)),
          activeDir,
          lastFileDirectory,
          ...bufferDirs,
          homeDir,
        ]
      : kind === "openFile"
        ? [activeDir, ...folders, lastFileDirectory, ...bufferDirs, homeDir]
        : [...folders, lastFileDirectory, activeDir, ...bufferDirs, homeDir];
  const unique: string[] = [];
  for (const candidate of raw) {
    if (candidate && !unique.some((existing) => samePath(existing, candidate))) {
      unique.push(candidate);
    }
  }
  return unique;
}

async function isExistingDirectoryOnDisk(dirPath: string): Promise<boolean> {
  try {
    return (await fs.stat(dirPath)).isDirectory();
  } catch {
    return false;
  }
}

async function nearestExistingDirectory(
  candidatePath: string,
  isDirectory: (dirPath: string) => Promise<boolean>,
): Promise<string | undefined> {
  let current = path.resolve(candidatePath);
  for (;;) {
    if (await isDirectory(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

export async function resolveDefaultDialogDirectory(
  context: DialogPathContext,
): Promise<string | undefined> {
  const homeDir = context.homeDir ?? os.homedir();
  const isDirectory = context.isDirectory ?? isExistingDirectoryOnDisk;
  const candidates = candidateDirectories(
    context.kind,
    context.state,
    context.lastFileDirectory,
    homeDir,
  );
  for (const candidate of candidates) {
    const resolved = await nearestExistingDirectory(candidate, isDirectory);
    if (resolved !== undefined) {
      return resolved;
    }
  }
  return undefined;
}
