import type { LineEnding, SaveLineEnding } from "./types.ts";

const LINE_FEED_CHAR_CODE = 10;
const CARRIAGE_RETURN_CHAR_CODE = 13;

export function normalizeLineEndings(value: string): string {
  return value.includes("\r") ? value.replace(/\r\n?/g, "\n") : value;
}

export function detectLineEnding(content: string): LineEnding {
  let lineFeedCount = 0;
  let carriageReturnLineFeedCount = 0;
  let carriageReturnCount = 0;
  for (let index = 0; index < content.length; index++) {
    const charCode = content.charCodeAt(index);
    if (charCode === CARRIAGE_RETURN_CHAR_CODE) {
      if (content.charCodeAt(index + 1) === LINE_FEED_CHAR_CODE) {
        carriageReturnLineFeedCount++;
        index++;
      } else {
        carriageReturnCount++;
      }
    } else if (charCode === LINE_FEED_CHAR_CODE) {
      lineFeedCount++;
    }
  }
  const detectedKinds =
    (carriageReturnLineFeedCount > 0 ? 1 : 0) +
    (lineFeedCount > 0 ? 1 : 0) +
    (carriageReturnCount > 0 ? 1 : 0);
  if (detectedKinds > 1) return "mixed";
  if (carriageReturnLineFeedCount > 0) return "crlf";
  if (carriageReturnCount > 0) return "cr";
  return "lf";
}

export function detectSaveLineEnding(content: string): SaveLineEnding {
  let crlfCount = 0;
  let lfOnlyCount = 0;
  for (let index = 0; index < content.length; index++) {
    const charCode = content.charCodeAt(index);
    if (charCode === CARRIAGE_RETURN_CHAR_CODE) {
      if (content.charCodeAt(index + 1) === LINE_FEED_CHAR_CODE) {
        crlfCount++;
        index++;
      }
    } else if (charCode === LINE_FEED_CHAR_CODE) {
      lfOnlyCount++;
    }
  }
  return crlfCount > lfOnlyCount ? "crlf" : "lf";
}
