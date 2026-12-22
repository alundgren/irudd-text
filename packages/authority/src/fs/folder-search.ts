import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import type { DocumentUri, Text } from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import type {
  FolderSearchMatch,
  FolderSearchParams,
  FolderSearchResult,
} from "../ipc/authority-api.ts";
import { TEMPORARY_FILE_PREFIX } from "./file-io.ts";
import { inspectFolder } from "./folder-discovery.ts";
import { runRipgrep } from "./ripgrep.ts";

const DEFAULT_MAX_MATCHES = 500;
const MAX_ALLOWED_MATCHES = 5_000;
const MAX_LINE_PREVIEW_LENGTH = 400;
const PREVIEW_LENGTH_BEFORE_MATCH = 100;
const UNSAVED_FILES_SEARCHED_AT_ONCE = 8;
const VISIBLE_FILE_ARGS = ["--hidden", "--glob", "!.git", "--glob", `!${TEMPORARY_FILE_PREFIX}*`];

export interface UnsavedText {
  readonly uri: DocumentUri;
  readonly text: Text;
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

function toBytes(value: RipgrepText): Buffer {
  return "text" in value ? Buffer.from(value.text, "utf8") : Buffer.from(value.bytes, "base64");
}

function parseMatch(outputLine: string): RipgrepMatch["data"] | undefined {
  const message = JSON.parse(outputLine) as RipgrepMatch | { readonly type: "other" };
  return message.type === "match" ? message.data : undefined;
}

function toSearchMatch(uri: DocumentUri, match: RipgrepMatch["data"]): FolderSearchMatch {
  const lineBytes = toBytes(match.lines);
  const lineText = lineBytes.toString("utf8").replace(/\r?\n$/, "");
  const matchIndex = lineBytes.subarray(0, match.submatches[0]?.start ?? 0).toString("utf8").length;
  const previewStart =
    lineText.length > MAX_LINE_PREVIEW_LENGTH
      ? Math.max(0, matchIndex - PREVIEW_LENGTH_BEFORE_MATCH)
      : 0;
  return {
    uri,
    line: match.line_number,
    column: matchIndex + 1,
    text: lineText.slice(previewStart, previewStart + MAX_LINE_PREVIEW_LENGTH),
  };
}

function buildSearchArgs(params: FolderSearchParams): readonly string[] {
  return [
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

export const searchFolder = Effect.fnUntraced(function* (
  params: FolderSearchParams,
  listUnsavedTexts: () => readonly UnsavedText[],
): Effect.fn.Return<FolderSearchResult, AuthorityError> {
  const problem = validateSearch(params);
  if (problem) {
    return yield* new AuthorityError({ code: "invalid_search", message: problem });
  }
  const { rootPath, rootUri } = yield* inspectFolder(params.path);
  const limit = params.limit ?? DEFAULT_MAX_MATCHES;
  const folderPrefix = rootUri.endsWith("/") ? rootUri : `${rootUri}/`;
  const unsaved = listUnsavedTexts().filter(({ uri }) => uri.startsWith(folderPrefix));
  const unsavedUris = new Set(unsaved.map(({ uri }) => uri));
  const uriOf = (relativePath: string): DocumentUri =>
    pathToFileURL(path.join(rootPath, relativePath)).href as DocumentUri;

  const matches: FolderSearchMatch[] = [];
  let truncated = false;
  const collect = (match: FolderSearchMatch): "continue" | "stop" => {
    if (matches.length === limit) {
      truncated = true;
      return "stop";
    }
    matches.push(match);
    return "continue";
  };

  const unsavedNotIgnored = new Set(
    [...unsavedUris].filter((uri) => !existsSync(fileURLToPath(uri))),
  );
  if (unsaved.length > 0) {
    yield* runRipgrep({
      args: ["--files", ...VISIBLE_FILE_ARGS],
      cwd: rootPath,
      onLine: (relativePath) => {
        const uri = uriOf(relativePath);
        if (unsavedUris.has(uri)) {
          unsavedNotIgnored.add(uri);
        }
        return unsavedNotIgnored.size === unsavedUris.size ? "stop" : "continue";
      },
    });
  }
  yield* Effect.forEach(
    unsaved.filter(({ uri }) => unsavedNotIgnored.has(uri)),
    ({ uri, text }) =>
      Effect.suspend(() =>
        truncated
          ? Effect.void
          : runRipgrep({
              args: [...buildSearchArgs(params), "-"],
              cwd: rootPath,
              input: text.toString(),
              onLine: (outputLine) => {
                const match = parseMatch(outputLine);
                return match ? collect(toSearchMatch(uri, match)) : "continue";
              },
            }),
      ),
    { concurrency: UNSAVED_FILES_SEARCHED_AT_ONCE, discard: true },
  );
  if (!truncated) {
    yield* runRipgrep({
      args: [...buildSearchArgs(params), ...VISIBLE_FILE_ARGS, "."],
      cwd: rootPath,
      onLine: (outputLine) => {
        const match = parseMatch(outputLine);
        if (!match) {
          return "continue";
        }
        const uri = uriOf(toBytes(match.path).toString("utf8"));
        return unsavedUris.has(uri) ? "continue" : collect(toSearchMatch(uri, match));
      },
    });
  }
  return { matches: matches.sort(compareMatches), truncated };
});
