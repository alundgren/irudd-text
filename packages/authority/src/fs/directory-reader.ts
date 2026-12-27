import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import type { DocumentUri } from "@irudd-text/core";
import { AuthorityError, toFileError } from "../authority-error.ts";
import {
  decodeDirectoryCursor,
  encodeDirectoryCursor,
  type DirectoryCursor,
} from "./directory-cursor.ts";
import { TEMPORARY_FILE_PREFIX } from "./file-io.ts";
import { RecentListings, type DirectoryListing, type ListedEntry } from "./recent-listings.ts";
import { canonicalizeFilePath, filePathToDocumentUri } from "./uri.ts";

const OPENDIR_BUFFER_SIZE = 512;
const DEFAULT_PAGE_ENTRIES = 5_000;
const MAX_PAGE_ENTRIES = 50_000;
const MAX_PAGE_CHARACTERS = 4_000_000;
const SYMLINK_STAT_CONCURRENCY = 16;

const SIMPLE_URI_SEGMENT = /^[A-Za-z0-9._-]+$/;

const NAME_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export type DirectoryEntryKind = "directory" | "file" | "other";

export interface InspectedFolder {
  readonly rootPath: string;
  readonly rootUri: DocumentUri;
}

export interface DirectoryEntry {
  readonly name: string;
  readonly path: string;
  readonly uri: DocumentUri;
  readonly kind: DirectoryEntryKind;
  readonly isSymlink: boolean;
}

export interface ReadDirectoryResult {
  readonly path: string;
  readonly uri: DocumentUri;
  readonly entries: readonly DirectoryEntry[];
  readonly totalEntries: number;
  readonly truncated: boolean;
  readonly nextCursor?: string;
}

export interface ReadDirectoryOptions {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

interface ListingPosition {
  readonly isDirectory: boolean;
  readonly name: string;
}

function normalizeLimit(limit?: number): Effect.Effect<number, AuthorityError> {
  if (limit === undefined) {
    return Effect.succeed(DEFAULT_PAGE_ENTRIES);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_ENTRIES) {
    return Effect.fail(
      new AuthorityError({
        code: "invalid_target",
        message: `limit must be an integer between 1 and ${MAX_PAGE_ENTRIES}.`,
      }),
    );
  }
  return Effect.succeed(limit);
}

function classifyDirent(dirent: {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}): { readonly kind: DirectoryEntryKind; readonly isSymlink: boolean } {
  if (dirent.isSymbolicLink()) {
    return { kind: "other", isSymlink: true };
  }
  if (dirent.isDirectory()) {
    return { kind: "directory", isSymlink: false };
  }
  if (dirent.isFile()) {
    return { kind: "file", isSymlink: false };
  }
  return { kind: "other", isSymlink: false };
}

function compareListedEntries(left: ListedEntry, right: ListedEntry): number {
  const leftIsDir = left.kind === "directory";
  const rightIsDir = right.kind === "directory";
  if (leftIsDir !== rightIsDir) {
    return leftIsDir ? -1 : 1;
  }
  const naturalOrder = NAME_COLLATOR.compare(left.name, right.name);
  if (naturalOrder !== 0) {
    return naturalOrder;
  }
  if (left.name === right.name) {
    return 0;
  }
  return left.name < right.name ? -1 : 1;
}

function comparePositions(left: ListingPosition, right: ListingPosition): number {
  if (left.isDirectory !== right.isDirectory) {
    return left.isDirectory ? -1 : 1;
  }
  const naturalOrder = NAME_COLLATOR.compare(left.name, right.name);
  if (naturalOrder !== 0) {
    return naturalOrder;
  }
  if (left.name === right.name) {
    return 0;
  }
  return left.name < right.name ? -1 : 1;
}

function positionOf(entry: ListedEntry): ListingPosition {
  return { isDirectory: entry.kind === "directory", name: entry.name };
}

function firstIndexAfter(entries: readonly ListedEntry[], position: ListingPosition): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (comparePositions(positionOf(entries[middle]!), position) > 0) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

async function resolveSymlinkKind(entryPath: string): Promise<DirectoryEntryKind> {
  try {
    const targetStats = await fs.stat(entryPath);
    if (targetStats.isDirectory()) {
      return "directory";
    }
    if (targetStats.isFile()) {
      return "file";
    }
    return "other";
  } catch {
    return "other";
  }
}

function toFolderError(folderPath: string, error: unknown): AuthorityError {
  const { code } = toFileError(error);
  const name = path.basename(folderPath) || folderPath;
  return new AuthorityError({
    code,
    message:
      code === "file_not_found"
        ? `${name} could not be found. It may have been moved or deleted.`
        : `${name} could not be opened. Check that it is a folder you can read.`,
  });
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
  const stats = yield* Effect.tryPromise({
    try: () => fs.stat(resolved),
    catch: (error) => toFolderError(resolved, error),
  });
  if (!stats.isDirectory()) {
    return yield* new AuthorityError({
      code: "invalid_target",
      message: `Path is not a directory: ${resolved}`,
    });
  }
  return {
    rootPath: resolved,
    rootUri: filePathToDocumentUri(resolved),
  };
});

async function scanDirectoryEntries(
  dir: Awaited<ReturnType<typeof fs.opendir>>,
  signal: AbortSignal,
): Promise<ListedEntry[]> {
  const entries: ListedEntry[] = [];
  while (!signal.aborted) {
    const dirent = await dir.read();
    if (dirent === null) {
      break;
    }
    if (!dirent.name.startsWith(TEMPORARY_FILE_PREFIX)) {
      entries.push({ name: dirent.name, ...classifyDirent(dirent) });
    }
  }
  return entries;
}

const listDirectory = Effect.fnUntraced(function* (
  rootPath: string,
): Effect.fn.Return<DirectoryListing, AuthorityError> {
  const scanned = yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => fs.opendir(rootPath, { bufferSize: OPENDIR_BUFFER_SIZE }),
      catch: toFileError,
    }),
    (dir) =>
      Effect.tryPromise({
        try: (signal) => scanDirectoryEntries(dir, signal),
        catch: toFileError,
      }),
    (dir) => Effect.promise(() => dir.close().catch(() => undefined)),
  );
  const hasSymlinks = scanned.some((entry) => entry.isSymlink);
  const entries = hasSymlinks
    ? yield* Effect.forEach(
        scanned,
        (entry) =>
          entry.isSymlink
            ? Effect.promise(async (): Promise<ListedEntry> => ({
                ...entry,
                kind: await resolveSymlinkKind(path.join(rootPath, entry.name)),
              }))
            : Effect.succeed(entry),
        { concurrency: SYMLINK_STAT_CONCURRENCY },
      )
    : scanned;
  entries.sort(compareListedEntries);
  return { id: crypto.randomUUID(), rootPath, entries };
});

function toDirectoryEntry(
  rootPath: string,
  rootUriPrefix: string,
  listed: ListedEntry,
): DirectoryEntry {
  const entryPath = path.join(rootPath, listed.name);
  const uri = SIMPLE_URI_SEGMENT.test(listed.name)
    ? (`${rootUriPrefix}${listed.name}` as DocumentUri)
    : (pathToFileURL(entryPath).href as DocumentUri);
  return {
    name: listed.name,
    path: entryPath,
    uri,
    kind: listed.kind,
    isSymlink: listed.isSymlink,
  };
}

function takePage(
  listing: DirectoryListing,
  rootUri: DocumentUri,
  startIndex: number,
  limit: number,
): readonly DirectoryEntry[] {
  const page: DirectoryEntry[] = [];
  const rootUriPrefix = rootUri.endsWith("/") ? rootUri : `${rootUri}/`;
  const endIndex = Math.min(listing.entries.length, startIndex + limit);
  let characters = 0;
  for (let index = startIndex; index < endIndex; index++) {
    const entry = toDirectoryEntry(listing.rootPath, rootUriPrefix, listing.entries[index]!);
    characters += entry.name.length + entry.path.length + entry.uri.length;
    if (page.length > 0 && characters > MAX_PAGE_CHARACTERS) {
      break;
    }
    page.push(entry);
  }
  return page;
}

function decodeCursor(
  encoded: string | undefined,
): Effect.Effect<DirectoryCursor | undefined, AuthorityError> {
  return encoded === undefined
    ? Effect.succeed(undefined)
    : Effect.try({ try: () => decodeDirectoryCursor(encoded), catch: toFileError });
}

export class DirectoryReader {
  private readonly recentListings = new RecentListings();

  readonly readPage = Effect.fnUntraced(function* (
    this: DirectoryReader,
    directoryPath: string,
    options?: ReadDirectoryOptions,
  ): Effect.fn.Return<ReadDirectoryResult, AuthorityError> {
    const limit = yield* normalizeLimit(options?.limit);
    const cursor = yield* decodeCursor(options?.cursor);
    const { rootPath, rootUri } = yield* inspectFolder(directoryPath);
    const kept = cursor && this.recentListings.find(cursor.listingId, rootPath);
    const listing = kept ?? (yield* listDirectory(rootPath));

    const startIndex = cursor ? firstIndexAfter(listing.entries, cursor) : 0;
    const entries = takePage(listing, rootUri, startIndex, limit);
    const lastEntry = listing.entries[startIndex + entries.length - 1];
    const hasMore = startIndex + entries.length < listing.entries.length;
    const page = {
      path: rootPath,
      uri: rootUri,
      entries,
      totalEntries: listing.entries.length,
      truncated: hasMore,
    };
    if (!hasMore || !lastEntry) {
      this.recentListings.forget(listing.id);
      return page;
    }
    this.recentListings.keep(listing);
    return {
      ...page,
      nextCursor: encodeDirectoryCursor({ listingId: listing.id, ...positionOf(lastEntry) }),
    };
  });

  close(): void {
    this.recentListings.clear();
  }
}
