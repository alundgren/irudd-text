import type { Text } from "@irudd-text/core";
import type { PlaceInCode } from "./walk.ts";

export interface FoundCode {
  readonly line: number;
  readonly endLine: number;
  readonly now: number | undefined;
  readonly isSame: boolean;
}

function sameWords(one: string, other: string): boolean {
  return one.trim() === other.trim();
}

export function findCode(text: Text, place: PlaceInCode): FoundCode {
  const { line, endLine, now, quote } = place;
  const movedBy = (distance: number, isSame: boolean): FoundCode => {
    const inside = (wanted: number): number => Math.max(1, Math.min(text.lines, wanted + distance));
    return {
      line: inside(line),
      endLine: inside(endLine),
      now: now === undefined ? undefined : inside(now),
      isSame,
    };
  };
  if (quote === undefined) {
    return movedBy(0, true);
  }
  const quoted = quote.split("\n");
  const isAt = (start: number): boolean =>
    start >= 1 &&
    start + quoted.length - 1 <= text.lines &&
    quoted.every((words, index) => sameWords(text.line(start + index).text, words));
  const furthest = Math.max(line, text.lines - line);
  for (let distance = 0; distance <= furthest; distance++) {
    for (const start of [line - distance, line + distance]) {
      if (isAt(start)) {
        return movedBy(start - line, true);
      }
    }
  }
  return movedBy(0, false);
}
