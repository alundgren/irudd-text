import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import type { DocumentUri, Text } from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import type {
  FolderSearchMatch,
  FolderSearchParams,
  FolderSearchResult,
} from "../ipc/authority-api.ts";
import { inspectFolder } from "./directory-reader.ts";
import { TEMPORARY_FILE_PREFIX } from "./file-io.ts";
import { walkFilesNearestFirst } from "./folder-files.ts";
import { runRipgrep } from "./ripgrep.ts";
import {
  buildLineMatcher,
  formatLinePreview,
  searchRawTextLines,
  searchRopeLines,
  type LineMatcher,
} from "./text-search.ts";

const DEFAULT_MAX_MATCHES = 500;
const MAX_ALLOWED_MATCHES = 5_000;
const BINARY_CHECK_BYTES = 8_192;
const FALLBACK_SEARCH_CONCURRENCY = 16;
const VISIBLE_FILE_ARGS = ["--no-ignore", "--hidden", "--glob", `!${TEMPORARY_FILE_PREFIX}*`];

export interface UnsavedText {
  readonly uri: DocumentUri;
  readonly text: Text;
}

export interface FolderSearchOptions {
  readonly disableRipgrep?: boolean | undefined;
}

type RipgrepText = { readonly text: string } | { readonly bytes: string };

interface RipgrepMatch {
  readonly type: "match";
  readonly data: {
    readonly path: RipgrepText;
    readonly lines: RipgrepText;
    readonly line_number: number;
    readonly submatches: readonly { readonly start: number }[];
  };
}

function toUtf8Text(value: RipgrepText): string {
  return "text" in value ? value.text : Buffer.from(value.bytes, "base64").toString("utf8");
}

function isAsciiPrefix(text: string, byteLength: number): boolean {
  if (byteLength > text.length) {
    return false;
  }
  for (let index = 0; index < byteLength; index++) {
    if (text.charCodeAt(index) >= 0x80) {
      return false;
    }
  }
  return true;
}

function parseMatch(outputLine: string): RipgrepMatch["data"] | undefined {
  if (!outputLine.startsWith('{"type":"match"')) {
    return undefined;
  }
  const message = JSON.parse(outputLine) as RipgrepMatch | { readonly type: "other" };
  return message.type === "match" ? message.data : undefined;
}

function toSearchMatch(uri: DocumentUri, match: RipgrepMatch["data"]): FolderSearchMatch {
  const byteStart = match.submatches[0]?.start ?? 0;
  let lineText: string;
  let matchIndex: number;
  if ("text" in match.lines) {
    const raw = match.lines.text;
    lineText = raw.endsWith("\r\n")
      ? raw.slice(0, -2)
      : raw.endsWith("\n")
        ? raw.slice(0, -1)
        : raw;
    matchIndex = isAsciiPrefix(lineText, byteStart)
      ? byteStart
      : Buffer.from(raw, "utf8").subarray(0, byteStart).toString("utf8").length;
  } else {
    const lineBytes = Buffer.from(match.lines.bytes, "base64");
    lineText = lineBytes.toString("utf8").replace(/\r?\n$/, "");
    matchIndex = lineBytes.subarray(0, byteStart).toString("utf8").length;
  }
  return {
    uri,
    line: match.line_number,
    column: matchIndex + 1,
    text: formatLinePreview(lineText, matchIndex),
  };
}

const MAX_RIPGREP_THREADS = 8;
const RIPGREP_THREADS = String(
  Math.min(MAX_RIPGREP_THREADS, Math.max(1, os.availableParallelism())),
);
const WINDOWS_SEARCH_ARGS: readonly string[] = process.platform === "win32" ? ["--no-mmap"] : [];

function buildSearchArgs(params: FolderSearchParams): readonly string[] {
  return [
    "-j",
    RIPGREP_THREADS,
    ...WINDOWS_SEARCH_ARGS,
    "--json",
    "--crlf",
    ...(params.regex ? [] : ["--fixed-strings"]),
    params.caseSensitive ? "--case-sensitive" : "--ignore-case",
    "--regexp",
    params.query,
  ];
}

function validateSearch(params: FolderSearchParams): string | undefined {
  if (params.query.length === 0 || /[\r\n\0]/.test(params.query)) {
    return "query must be a single line of text.";
  }
  const limit = params.limit ?? DEFAULT_MAX_MATCHES;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ALLOWED_MATCHES) {
    return `limit must be an integer between 1 and ${MAX_ALLOWED_MATCHES}.`;
  }
  return undefined;
}

function compareMatches(left: FolderSearchMatch, right: FolderSearchMatch): number {
  if (left.uri !== right.uri) {
    return left.uri < right.uri ? -1 : 1;
  }
  return left.line - right.line;
}

function isUriInsideFolder(uri: DocumentUri, folderPrefix: string): boolean {
  if (process.platform === "win32") {
    return uri.toLowerCase().startsWith(folderPrefix.toLowerCase());
  }
  return uri.startsWith(folderPrefix);
}

function looksBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, BINARY_CHECK_BYTES).includes(0);
}

async function searchSingleFileInNode(
  filePath: string,
  uri: DocumentUri,
  matchLine: LineMatcher,
  collect: (match: FolderSearchMatch) => "continue" | "stop",
): Promise<"continue" | "stop"> {
  let rawBytes: Buffer;
  try {
    rawBytes = await fs.readFile(filePath);
  } catch {
    return "continue";
  }
  if (looksBinary(rawBytes)) {
    return "continue";
  }
  const text = rawBytes.toString("utf8");
  return searchRawTextLines(uri, text, matchLine, collect);
}

function searchDiskWithNode(
  rootPath: string,
  matchLine: LineMatcher,
  unsavedUris: ReadonlySet<string>,
  collect: (match: FolderSearchMatch) => "continue" | "stop",
): Effect.Effect<void, AuthorityError> {
  return Effect.promise(async () => {
    const files = await Array.fromAsync(walkFilesNearestFirst(rootPath));
    let stopped = false;
    let nextIndex = 0;

    const worker = async (): Promise<void> => {
      while (!stopped) {
        const index = nextIndex++;
        if (index >= files.length) {
          return;
        }
        const filePath = files[index]!;
        const uri = pathToFileURL(filePath).href as DocumentUri;
        if (unsavedUris.has(uri)) {
          continue;
        }
        const status = await searchSingleFileInNode(filePath, uri, matchLine, collect);
        if (status === "stop") {
          stopped = true;
          return;
        }
      }
    };

    const workerCount = Math.min(FALLBACK_SEARCH_CONCURRENCY, files.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  });
}

export const searchFolder = Effect.fnUntraced(function* (
  params: FolderSearchParams,
  listUnsavedTexts: () => readonly UnsavedText[],
  options?: FolderSearchOptions,
): Effect.fn.Return<FolderSearchResult, AuthorityError> {
  const problem = validateSearch(params);
  if (problem) {
    return yield* new AuthorityError({ code: "invalid_search", message: problem });
  }
  const matchLine = yield* Effect.try({
    try: () => buildLineMatcher(params),
    catch: (error) =>
      error instanceof AuthorityError
        ? error
        : new AuthorityError({ code: "invalid_search", message: String(error) }),
  });

  const { rootPath, rootUri } = yield* inspectFolder(params.path);
  const limit = params.limit ?? DEFAULT_MAX_MATCHES;
  const folderPrefix = rootUri.endsWith("/") ? rootUri : `${rootUri}/`;
  const unsaved = listUnsavedTexts().filter(({ uri }) => isUriInsideFolder(uri, folderPrefix));
  const unsavedUris = new Set<string>(unsaved.map(({ uri }) => uri));
  const uriOf = (relativePath: string): DocumentUri =>
    pathToFileURL(path.join(rootPath, relativePath)).href as DocumentUri;

  const matches: FolderSearchMatch[] = [];
  let truncated = false;
  const collect = (match: FolderSearchMatch): "continue" | "stop" => {
    if (matches.length >= limit) {
      truncated = true;
      return "stop";
    }
    matches.push(match);
    return "continue";
  };

  for (const { uri, text } of unsaved) {
    if (truncated) {
      break;
    }
    searchRopeLines(uri, text, matchLine, collect);
  }

  if (!truncated) {
    if (options?.disableRipgrep) {
      yield* searchDiskWithNode(rootPath, matchLine, unsavedUris, collect);
    } else {
      yield* runRipgrep({
        args: [...buildSearchArgs(params), ...VISIBLE_FILE_ARGS, "."],
        cwd: rootPath,
        onLine: (outputLine) => {
          const match = parseMatch(outputLine);
          if (!match) {
            return "continue";
          }
          const uri = uriOf(toUtf8Text(match.path));
          return unsavedUris.has(uri) ? "continue" : collect(toSearchMatch(uri, match));
        },
      }).pipe(
        Effect.catchIf(
          (error) => error.code === "missing_tool",
          () => searchDiskWithNode(rootPath, matchLine, unsavedUris, collect),
        ),
      );
    }
  }

  return { matches: matches.sort(compareMatches), truncated };
});
