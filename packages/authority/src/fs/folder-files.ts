import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";
import type { AuthorityError } from "../authority-error.ts";
import type { FolderFiles } from "../ipc/authority-api.ts";
import { inspectFolder } from "./directory-reader.ts";
import { TEMPORARY_FILE_PREFIX } from "./file-io.ts";

const DEFAULT_MAX_FILES = 50_000;
const DIRECTORIES_READ_AT_ONCE = 32;
const HUGE_FOLDERS_READ_LAST = new Set([".git", "node_modules"]);

async function readEntries(directory: string): Promise<readonly Dirent[]> {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function isLinkToFile(entryPath: string): Promise<boolean> {
  try {
    return (await fs.stat(entryPath)).isFile();
  } catch {
    return false;
  }
}

export async function* walkFilesNearestFirst(rootPath: string): AsyncGenerator<string> {
  let near = [rootPath];
  let last: string[] = [];
  while (near.length > 0 || last.length > 0) {
    if (near.length === 0) {
      near = last;
      last = [];
    }
    const directories = near.splice(0, DIRECTORIES_READ_AT_ONCE);
    const listings = await Promise.all(directories.map(readEntries));
    for (const [index, entries] of listings.entries()) {
      for (const entry of entries) {
        const entryPath = path.join(directories[index]!, entry.name);
        if (entry.isDirectory()) {
          (HUGE_FOLDERS_READ_LAST.has(entry.name) ? last : near).push(entryPath);
        } else if (entry.name.startsWith(TEMPORARY_FILE_PREFIX)) {
          continue;
        } else if (entry.isFile() || (entry.isSymbolicLink() && (await isLinkToFile(entryPath)))) {
          yield entryPath;
        }
      }
    }
  }
}

export const listFolderFiles = Effect.fnUntraced(function* (
  folderPath: string,
  limit = DEFAULT_MAX_FILES,
): Effect.fn.Return<FolderFiles, AuthorityError> {
  const { rootPath } = yield* inspectFolder(folderPath);
  return yield* Effect.promise(async (signal) => {
    const paths: string[] = [];
    for await (const filePath of walkFilesNearestFirst(rootPath)) {
      if (signal.aborted || paths.length >= limit) {
        return { paths, truncated: true };
      }
      paths.push(path.relative(rootPath, filePath).replaceAll(path.sep, "/"));
    }
    return { paths, truncated: false };
  });
});
