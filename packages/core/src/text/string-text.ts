import { applyChangeSetToString } from "./change-set.ts";
import type { ChangeSet, LineEnding, LineInfo, SaveLineEnding, Text } from "./types.ts";

const LINE_FEED_CHAR_CODE = 10;
const CARRIAGE_RETURN_CHAR_CODE = 13;
const FIRST_LINE_NUMBER = 1;

export class StringText implements Text {
  private readonly content: string;
  private readonly lineStarts: readonly number[];
  private readonly lineEnds: readonly number[];

  private constructor(content: string) {
    this.content = content;
    const starts: number[] = [0];
    const ends: number[] = [];

    for (let index = 0; index < content.length; index++) {
      const charCode = content.charCodeAt(index);
      if (charCode === LINE_FEED_CHAR_CODE) {
        ends.push(index);
        starts.push(index + 1);
      } else if (charCode === CARRIAGE_RETURN_CHAR_CODE) {
        ends.push(index);
        if (content.charCodeAt(index + 1) === LINE_FEED_CHAR_CODE) {
          index++;
        }
        starts.push(index + 1);
      }
    }
    ends.push(content.length);

    this.lineStarts = starts;
    this.lineEnds = ends;
  }

  static of(content: string): StringText {
    return new StringText(content);
  }

  get length(): number {
    return this.content.length;
  }

  get lines(): number {
    return this.lineStarts.length;
  }

  toString(): string {
    return this.content;
  }

  slice(from: number, to: number = this.content.length): string {
    if (from < 0 || to < from || to > this.content.length) {
      throw new RangeError(`Invalid slice [${from}, ${to}] for length ${this.content.length}.`);
    }
    return this.content.slice(from, to);
  }

  line(lineNumber: number): LineInfo {
    if (
      !Number.isInteger(lineNumber) ||
      lineNumber < FIRST_LINE_NUMBER ||
      lineNumber > this.lineStarts.length
    ) {
      throw new RangeError(
        `Line ${lineNumber} out of range ${FIRST_LINE_NUMBER}..${this.lineStarts.length}.`,
      );
    }
    const lineIndex = lineNumber - FIRST_LINE_NUMBER;
    const from = this.lineStarts[lineIndex]!;
    const to = this.lineEnds[lineIndex]!;
    return { number: lineNumber, from, to, text: this.content.slice(from, to) };
  }

  lineAt(offset: number): LineInfo {
    if (offset < 0 || offset > this.content.length) {
      throw new RangeError(`Offset ${offset} out of range 0..${this.content.length}.`);
    }
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >>> 1;
      if (this.lineStarts[mid]! <= offset) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return this.line(low + FIRST_LINE_NUMBER);
  }

  apply(changeSet: ChangeSet): Text {
    return new StringText(applyChangeSetToString(this.content, changeSet));
  }
}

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

function detectMajorityLineEnding(content: string): SaveLineEnding {
  let carriageReturnLineFeedCount = 0;
  let lineFeedCount = 0;
  for (let index = 0; index < content.length; index++) {
    const charCode = content.charCodeAt(index);
    if (charCode === CARRIAGE_RETURN_CHAR_CODE) {
      if (content.charCodeAt(index + 1) === LINE_FEED_CHAR_CODE) {
        carriageReturnLineFeedCount++;
        index++;
      }
    } else if (charCode === LINE_FEED_CHAR_CODE) {
      lineFeedCount++;
    }
  }
  return carriageReturnLineFeedCount > lineFeedCount ? "crlf" : "lf";
}

export function chooseSaveLineEnding(content: string): SaveLineEnding {
  const detected = detectLineEnding(content);
  if (detected === "mixed") {
    return detectMajorityLineEnding(content);
  }
  return detected === "crlf" ? "crlf" : "lf";
}
