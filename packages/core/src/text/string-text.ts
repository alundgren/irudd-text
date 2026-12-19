import { applyChangeSetToString } from "./change-set.ts";
import type { ChangeSet, LineEnding, LineInfo, Text } from "./types.ts";

/**
 * Simple string-backed Text implementation, also kept permanently as the
 * differential fuzz oracle for future rope or piece-tree implementations.
 */
export class StringText implements Text {
  private readonly content: string;
  private readonly lineStarts: readonly number[];
  private readonly lineEnds: readonly number[];

  private constructor(content: string) {
    this.content = content;
    const starts: number[] = [0];
    const ends: number[] = [];

    for (let i = 0; i < content.length; i++) {
      const code = content.charCodeAt(i);
      if (code === 10) {
        // \n
        ends.push(i);
        starts.push(i + 1);
      } else if (code === 13) {
        // \r or \r\n
        ends.push(i);
        if (content.charCodeAt(i + 1) === 10) {
          i++;
        }
        starts.push(i + 1);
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

  line(number: number): LineInfo {
    if (!Number.isInteger(number) || number < 1 || number > this.lineStarts.length) {
      throw new RangeError(`Line ${number} out of range 1..${this.lineStarts.length}.`);
    }
    const index = number - 1;
    const from = this.lineStarts[index]!;
    const to = this.lineEnds[index]!;
    return { number, from, to, text: this.content.slice(from, to) };
  }

  lineAt(pos: number): LineInfo {
    if (pos < 0 || pos > this.content.length) {
      throw new RangeError(`Position ${pos} out of range 0..${this.content.length}.`);
    }
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >>> 1;
      if (this.lineStarts[mid]! <= pos) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return this.line(low + 1);
  }

  apply(changes: ChangeSet): Text {
    return new StringText(applyChangeSetToString(this.content, changes));
  }
}

export function detectLineEnding(content: string): LineEnding {
  let lf = 0;
  let crlf = 0;
  for (let i = 0; i < content.length; i++) {
    const code = content.charCodeAt(i);
    if (code === 13 && content.charCodeAt(i + 1) === 10) {
      crlf++;
      i++;
    } else if (code === 10) {
      lf++;
    }
  }
  if (crlf > 0 && lf > 0) return "mixed";
  if (crlf > 0) return "crlf";
  return "lf";
}
