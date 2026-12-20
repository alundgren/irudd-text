import { createChangeSet } from "../text/change-set.ts";
import type { ChangeSet, Text, TextChange } from "../text/types.ts";

const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;
const MAX_LINE_DIFF_LINES = 2_000;
const MAX_LCS_CELLS = 400_000;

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

function buildLcsTable(
  leftLines: readonly LineSegment[],
  rightLines: readonly LineSegment[],
): Int32Array {
  const rows = leftLines.length + 1;
  const cols = rightLines.length + 1;
  const table = new Int32Array(rows * cols);

  for (let leftIndex = leftLines.length - 1; leftIndex >= 0; leftIndex--) {
    const leftText = leftLines[leftIndex]!.text;
    const rowOffset = leftIndex * cols;
    const nextRowOffset = (leftIndex + 1) * cols;
    for (let rightIndex = rightLines.length - 1; rightIndex >= 0; rightIndex--) {
      if (leftText === rightLines[rightIndex]!.text) {
        table[rowOffset + rightIndex] = table[nextRowOffset + rightIndex + 1]! + 1;
      } else {
        const down = table[nextRowOffset + rightIndex]!;
        const right = table[rowOffset + rightIndex + 1]!;
        table[rowOffset + rightIndex] = down >= right ? down : right;
      }
    }
  }
  return table;
}

function extractLineChanges(
  leftLines: readonly LineSegment[],
  rightLines: readonly LineSegment[],
  table: Int32Array,
  fallbackBaseOffset: number,
): readonly TextChange[] {
  const cols = rightLines.length + 1;
  const changes: TextChange[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  let pendingFrom: number | undefined;
  let pendingTo = fallbackBaseOffset;
  let pendingInsert = "";

  const flushPending = (): void => {
    if (pendingFrom !== undefined) {
      changes.push({ from: pendingFrom, to: pendingTo, insert: pendingInsert });
      pendingFrom = undefined;
      pendingInsert = "";
    }
  };

  while (leftIndex < leftLines.length || rightIndex < rightLines.length) {
    const leftSegment = leftLines[leftIndex];
    const rightSegment = rightLines[rightIndex];
    if (leftSegment && rightSegment && leftSegment.text === rightSegment.text) {
      flushPending();
      leftIndex++;
      rightIndex++;
      continue;
    }

    const currentOffset = leftSegment
      ? leftSegment.offset
      : leftLines.length > 0
        ? leftLines[leftLines.length - 1]!.offset + leftLines[leftLines.length - 1]!.text.length
        : fallbackBaseOffset;

    if (pendingFrom === undefined) {
      pendingFrom = currentOffset;
      pendingTo = currentOffset;
    }

    const takeLeft =
      leftSegment !== undefined &&
      (rightSegment === undefined ||
        table[(leftIndex + 1) * cols + rightIndex]! >= table[leftIndex * cols + rightIndex + 1]!);

    if (takeLeft) {
      pendingTo = leftSegment.offset + leftSegment.text.length;
      leftIndex++;
    } else if (rightSegment !== undefined) {
      pendingInsert += rightSegment.text;
      rightIndex++;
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

export function computeMinimalChangeSet(before: Text, afterContent: string): ChangeSet {
  const beforeContent = before.toString();
  if (beforeContent === afterContent) {
    return createChangeSet(beforeContent.length, []);
  }

  const prefixLength = findCommonPrefixLength(beforeContent, afterContent);
  const suffixLength = findCommonSuffixLength(beforeContent, afterContent, prefixLength);
  const beforeMiddleEnd = beforeContent.length - suffixLength;
  const afterMiddleEnd = afterContent.length - suffixLength;
  const beforeMiddle = beforeContent.slice(prefixLength, beforeMiddleEnd);
  const afterMiddle = afterContent.slice(prefixLength, afterMiddleEnd);

  if (beforeMiddle.includes("\n") || afterMiddle.includes("\n")) {
    const leftLines = splitPreservingNewlines(beforeMiddle, prefixLength);
    const rightLines = splitPreservingNewlines(afterMiddle, prefixLength);
    const cellCount = (leftLines.length + 1) * (rightLines.length + 1);
    if (
      leftLines.length <= MAX_LINE_DIFF_LINES &&
      rightLines.length <= MAX_LINE_DIFF_LINES &&
      cellCount <= MAX_LCS_CELLS
    ) {
      const table = buildLcsTable(leftLines, rightLines);
      const rawChanges = extractLineChanges(leftLines, rightLines, table, prefixLength);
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

  return createChangeSet(beforeContent.length, [
    {
      from: prefixLength,
      to: beforeMiddleEnd,
      insert: afterMiddle,
    },
  ]);
}
