import type { DocumentUri, Text } from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import type { FolderSearchMatch } from "../ipc/authority-api.ts";

export const MAX_LINE_PREVIEW_LENGTH = 400;
export const PREVIEW_LENGTH_BEFORE_MATCH = 100;

export type LineMatcher = (lineText: string) => number;

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileCaseInsensitiveLiteral(query: string): RegExp {
  const escaped = escapeRegExpLiteral(query);
  try {
    return new RegExp(escaped, "iu");
  } catch {
    return new RegExp(escaped, "i");
  }
}

export function buildLineMatcher(options: {
  readonly query: string;
  readonly regex?: boolean | undefined;
  readonly caseSensitive?: boolean | undefined;
}): LineMatcher {
  const caseSensitive = options.caseSensitive === true;
  if (options.regex === true) {
    try {
      const flags = caseSensitive ? "u" : "iu";
      const pattern = new RegExp(options.query, flags);
      return (lineText: string) => {
        const match = pattern.exec(lineText);
        return match ? match.index : -1;
      };
    } catch (error) {
      throw new AuthorityError({
        code: "invalid_search",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (caseSensitive) {
    return (lineText: string) => lineText.indexOf(options.query);
  }
  const literalPattern = compileCaseInsensitiveLiteral(options.query);
  return (lineText: string) => {
    const match = literalPattern.exec(lineText);
    return match ? match.index : -1;
  };
}

export function formatLinePreview(lineText: string, matchIndex: number): string {
  const previewStart =
    lineText.length > MAX_LINE_PREVIEW_LENGTH
      ? Math.max(0, matchIndex - PREVIEW_LENGTH_BEFORE_MATCH)
      : 0;
  return lineText.slice(previewStart, previewStart + MAX_LINE_PREVIEW_LENGTH);
}

export function searchRopeLines(
  uri: DocumentUri,
  text: Text,
  matchLine: LineMatcher,
  collect: (match: FolderSearchMatch) => "continue" | "stop",
): "continue" | "stop" {
  const totalLines = text.lines;
  for (let lineNumber = 1; lineNumber <= totalLines; lineNumber++) {
    const lineText = text.line(lineNumber).text;
    const matchIndex = matchLine(lineText);
    if (matchIndex < 0) {
      continue;
    }
    const status = collect({
      uri,
      line: lineNumber,
      column: matchIndex + 1,
      text: formatLinePreview(lineText, matchIndex),
    });
    if (status === "stop") {
      return "stop";
    }
  }
  return "continue";
}

export function searchRawTextLines(
  uri: DocumentUri,
  rawText: string,
  matchLine: LineMatcher,
  collect: (match: FolderSearchMatch) => "continue" | "stop",
): "continue" | "stop" {
  let lineNumber = 1;
  let lineStart = 0;
  while (lineStart <= rawText.length) {
    const newlineIndex = rawText.indexOf("\n", lineStart);
    const lineEnd = newlineIndex === -1 ? rawText.length : newlineIndex;
    const withoutCr =
      lineEnd > lineStart && rawText.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    if (newlineIndex === -1 && lineStart === rawText.length && lineNumber > 1) {
      break;
    }
    const lineText = rawText.slice(lineStart, withoutCr);
    const matchIndex = matchLine(lineText);
    if (matchIndex >= 0) {
      const status = collect({
        uri,
        line: lineNumber,
        column: matchIndex + 1,
        text: formatLinePreview(lineText, matchIndex),
      });
      if (status === "stop") {
        return "stop";
      }
    }
    if (newlineIndex === -1) {
      break;
    }
    lineStart = newlineIndex + 1;
    lineNumber++;
  }
  return "continue";
}
