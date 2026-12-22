import { createChangeSet } from "../text/change-set.ts";
import type { ChangeSet, Text, TextChange } from "../text/types.ts";

const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;
const MAX_MYERS_EDIT_DISTANCE = 1_000;
const MAX_LINE_COUNT_FOR_MYERS = 100_000;

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= HIGH_SURROGATE_START && codeUnit <= HIGH_SURROGATE_END;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= LOW_SURROGATE_START && codeUnit <= LOW_SURROGATE_END;
}

function findCommonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let prefixLength = 0;
  while (prefixLength < limit && left.charCodeAt(prefixLength) === right.charCodeAt(prefixLength)) {
    prefixLength++;
  }
  if (
    prefixLength > 0 &&
    isHighSurrogate(left.charCodeAt(prefixLength - 1)) &&
    (isLowSurrogate(left.charCodeAt(prefixLength)) ||
      isLowSurrogate(right.charCodeAt(prefixLength)))
  ) {
    prefixLength--;
  }
  return prefixLength;
}

function findCommonSuffixLength(left: string, right: string, prefixLength: number): number {
  const maxSuffix = Math.min(left.length, right.length) - prefixLength;
  let suffixLength = 0;
  while (
    suffixLength < maxSuffix &&
    left.charCodeAt(left.length - 1 - suffixLength) ===
      right.charCodeAt(right.length - 1 - suffixLength)
  ) {
    suffixLength++;
  }
  if (
    suffixLength > 0 &&
    isLowSurrogate(left.charCodeAt(left.length - suffixLength)) &&
    (isHighSurrogate(left.charCodeAt(left.length - suffixLength - 1)) ||
      isHighSurrogate(right.charCodeAt(right.length - suffixLength - 1)))
  ) {
    suffixLength--;
  }
  return suffixLength;
}

interface LineSegment {
  readonly offset: number;
  readonly text: string;
}

function splitPreservingNewlines(content: string, baseOffset: number): readonly LineSegment[] {
  const segments: LineSegment[] = [];
  let start = 0;
  for (let index = 0; index < content.length; index++) {
    if (content.charCodeAt(index) === 10) {
      segments.push({ offset: baseOffset + start, text: content.slice(start, index + 1) });
      start = index + 1;
    }
  }
  if (start < content.length) {
    segments.push({ offset: baseOffset + start, text: content.slice(start) });
  }
  return segments;
}

type DiffStep = { readonly kind: "equal" | "delete" | "insert"; readonly index: number };

function computeMyersTrace(
  leftLines: readonly LineSegment[],
  rightLines: readonly LineSegment[],
  maxDistance: number,
): readonly Int32Array[] | undefined {
  const leftLength = leftLines.length;
  const rightLength = rightLines.length;
  const offset = maxDistance;
  const vector = new Int32Array(2 * maxDistance + 1);
  const trace: Int32Array[] = [];

  for (let distance = 0; distance <= maxDistance; distance++) {
    trace.push(vector.slice());
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const diagonalIndex = offset + diagonal;
      const moveDown =
        diagonal === -distance ||
        (diagonal !== distance && vector[diagonalIndex - 1]! < vector[diagonalIndex + 1]!);
      let x = moveDown ? vector[diagonalIndex + 1]! : vector[diagonalIndex - 1]! + 1;
      let y = x - diagonal;
      while (x < leftLength && y < rightLength && leftLines[x]!.text === rightLines[y]!.text) {
        x++;
        y++;
      }
      vector[diagonalIndex] = x;
      if (x >= leftLength && y >= rightLength) {
        return trace;
      }
    }
  }
  return undefined;
}

function backtrackMyersSteps(
  leftLength: number,
  rightLength: number,
  trace: readonly Int32Array[],
  maxDistance: number,
): readonly DiffStep[] {
  const offset = maxDistance;
  const reversed: DiffStep[] = [];
  let x = leftLength;
  let y = rightLength;

  for (let distance = trace.length - 1; distance >= 0; distance--) {
    const vector = trace[distance]!;
    const diagonal = x - y;
    const moveDown =
      diagonal === -distance ||
      (diagonal !== distance && vector[offset + diagonal - 1]! < vector[offset + diagonal + 1]!);
    const prevDiagonal = moveDown ? diagonal + 1 : diagonal - 1;
    const prevX = vector[offset + prevDiagonal]!;
    const prevY = prevX - prevDiagonal;

    while (x > prevX && y > prevY) {
      x--;
      y--;
      reversed.push({ kind: "equal", index: x });
    }
    if (distance > 0) {
      if (x === prevX) {
        y--;
        reversed.push({ kind: "insert", index: y });
      } else {
        x--;
        reversed.push({ kind: "delete", index: x });
      }
    }
  }
  reversed.reverse();
  return reversed;
}

function extractChangesFromSteps(
  leftLines: readonly LineSegment[],
  rightLines: readonly LineSegment[],
  steps: readonly DiffStep[],
  fallbackBaseOffset: number,
): readonly TextChange[] {
  const changes: TextChange[] = [];
  let leftCursor = 0;
  let pendingFrom: number | undefined;
  let pendingTo = fallbackBaseOffset;
  let pendingInsert = "";

  const currentLeftOffset = (): number => {
    const segment = leftLines[leftCursor];
    if (segment) {
      return segment.offset;
    }
    if (leftLines.length > 0) {
      const last = leftLines[leftLines.length - 1]!;
      return last.offset + last.text.length;
    }
    return fallbackBaseOffset;
  };

  const flushPending = (): void => {
    if (pendingFrom !== undefined) {
      changes.push({ from: pendingFrom, to: pendingTo, insert: pendingInsert });
      pendingFrom = undefined;
      pendingInsert = "";
    }
  };

  for (const step of steps) {
    if (step.kind === "equal") {
      flushPending();
      leftCursor++;
      continue;
    }
    if (pendingFrom === undefined) {
      const offset = currentLeftOffset();
      pendingFrom = offset;
      pendingTo = offset;
    }
    if (step.kind === "delete") {
      const segment = leftLines[step.index]!;
      pendingTo = segment.offset + segment.text.length;
      leftCursor++;
    } else {
      pendingInsert += rightLines[step.index]!.text;
    }
  }
  flushPending();
  return changes;
}

function trimSingleChange(baseContent: string, change: TextChange): TextChange | undefined {
  const deleted = baseContent.slice(change.from, change.to);
  if (deleted === change.insert) {
    return undefined;
  }
  const prefixLength = findCommonPrefixLength(deleted, change.insert);
  const suffixLength = findCommonSuffixLength(deleted, change.insert, prefixLength);
  return {
    from: change.from + prefixLength,
    to: change.to - suffixLength,
    insert: change.insert.slice(prefixLength, change.insert.length - suffixLength),
  };
}

export function computeMinimalChangeSet(before: Text, after: Text): ChangeSet {
  if (before.equals(after)) {
    return createChangeSet(before.length, []);
  }
  const beforeContent = before.toString();
  const afterContent = after.toString();

  const prefixLength = findCommonPrefixLength(beforeContent, afterContent);
  const suffixLength = findCommonSuffixLength(beforeContent, afterContent, prefixLength);
  const beforeMiddleEnd = beforeContent.length - suffixLength;
  const afterMiddleEnd = afterContent.length - suffixLength;
  const beforeMiddle = beforeContent.slice(prefixLength, beforeMiddleEnd);
  const afterMiddle = afterContent.slice(prefixLength, afterMiddleEnd);

  if (beforeMiddle.includes("\n") || afterMiddle.includes("\n")) {
    const leftLines = splitPreservingNewlines(beforeMiddle, prefixLength);
    const rightLines = splitPreservingNewlines(afterMiddle, prefixLength);
    if (
      leftLines.length <= MAX_LINE_COUNT_FOR_MYERS &&
      rightLines.length <= MAX_LINE_COUNT_FOR_MYERS
    ) {
      const maxDistance = Math.min(MAX_MYERS_EDIT_DISTANCE, leftLines.length + rightLines.length);
      const trace = computeMyersTrace(leftLines, rightLines, maxDistance);
      if (trace) {
        const steps = backtrackMyersSteps(leftLines.length, rightLines.length, trace, maxDistance);
        const rawChanges = extractChangesFromSteps(leftLines, rightLines, steps, prefixLength);
        const trimmedChanges: TextChange[] = [];
        for (const rawChange of rawChanges) {
          const trimmed = trimSingleChange(beforeContent, rawChange);
          if (trimmed) {
            trimmedChanges.push(trimmed);
          }
        }
        return createChangeSet(beforeContent.length, trimmedChanges);
      }
    }
  }

  return createChangeSet(beforeContent.length, [
    {
      from: prefixLength,
      to: beforeMiddleEnd,
      insert: afterMiddle,
    },
  ]);
}
