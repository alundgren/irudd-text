import type { Text } from "@irudd-text/core";
import { codeUnitStepAt, snapToCodePointBoundary } from "../code-point.ts";
import type { LineContentRow } from "./highlights.ts";

export interface TextNodePosition {
  readonly node: globalThis.Text;
  readonly offset: number;
}

export function locateTextOffset(
  content: HTMLElement,
  targetOffset: number,
  preferStartOfNext = false,
): TextNodePosition | undefined {
  let remaining = Math.max(0, targetOffset);
  let lastText: globalThis.Text | undefined;
  for (let child = content.firstChild; child !== null; child = child.nextSibling) {
    const textNode =
      child.nodeType === Node.TEXT_NODE
        ? (child as globalThis.Text)
        : child.firstChild?.nodeType === Node.TEXT_NODE
          ? (child.firstChild as globalThis.Text)
          : undefined;
    if (!textNode) {
      continue;
    }
    const length = textNode.data.length;
    if (preferStartOfNext ? remaining < length : remaining <= length) {
      return { node: textNode, offset: remaining };
    }
    remaining -= length;
    lastText = textNode;
  }
  return lastText ? { node: lastText, offset: lastText.data.length } : undefined;
}

function firstNonEmptyRect(rects: DOMRectList): DOMRect | undefined {
  for (let index = 0; index < rects.length; index++) {
    const rect = rects[index]!;
    if (rect.width > 0) {
      return rect;
    }
  }
  return rects.length > 0 ? rects[0]! : undefined;
}

export function drawnScaleOf(element: HTMLElement): number {
  const laidOutWidth = element.offsetWidth;
  const drawnWidth = element.getBoundingClientRect().width;
  return laidOutWidth > 0 && drawnWidth > 0 ? drawnWidth / laidOutWidth : 1;
}

export function measureTextOffsetRect(options: {
  readonly text: Text;
  readonly offset: number;
  readonly activeByLine: ReadonlyMap<number, LineContentRow>;
  readonly lineHeight: number;
}): DOMRect | undefined {
  const { text, offset, activeByLine, lineHeight } = options;
  const clamped = snapToCodePointBoundary(text, offset);
  const lineInfo = text.lineAt(clamped);
  const row = activeByLine.get(lineInfo.number);
  if (!row) {
    return undefined;
  }
  const column = Math.max(0, Math.min(lineInfo.text.length, clamped - lineInfo.from));
  const hasNextChar = column < lineInfo.text.length;
  const startPos = locateTextOffset(row.content, column, hasNextChar);
  if (!startPos) {
    const rect = row.content.getBoundingClientRect();
    return new DOMRect(rect.left, rect.top, 0, lineHeight);
  }
  const domRange = row.content.ownerDocument.createRange();
  if (hasNextChar) {
    const step = codeUnitStepAt(lineInfo.text, column);
    const endPos = locateTextOffset(row.content, column + step, false);
    if (endPos) {
      domRange.setStart(startPos.node, startPos.offset);
      domRange.setEnd(endPos.node, endPos.offset);
      const first = firstNonEmptyRect(domRange.getClientRects());
      if (first) {
        return new DOMRect(first.left, first.top, first.width, lineHeight);
      }
    }
  }
  domRange.setStart(startPos.node, startPos.offset);
  domRange.setEnd(startPos.node, startPos.offset);
  const rects = domRange.getClientRects();
  if (rects.length > 0) {
    const first = rects[0]!;
    return new DOMRect(first.left, first.top, 0, lineHeight);
  }
  const contentRect = row.content.getBoundingClientRect();
  return new DOMRect(contentRect.right, contentRect.top, 0, lineHeight);
}

export function hitTestTextPointToOffset(options: {
  readonly text: Text;
  readonly spacer: HTMLElement;
  readonly activeByLine: ReadonlyMap<number, LineContentRow>;
  readonly lineHeight: number;
  readonly clientX: number;
  readonly clientY: number;
}): number {
  const { text, spacer, activeByLine, lineHeight, clientX, clientY } = options;
  const spacerRect = spacer.getBoundingClientRect();
  const drawnLineHeight = lineHeight * drawnScaleOf(spacer);
  const relativeY = clientY - spacerRect.top;
  const lineNumber = Math.max(1, Math.min(text.lines, Math.floor(relativeY / drawnLineHeight) + 1));
  const lineInfo = text.line(lineNumber);
  const row = activeByLine.get(lineNumber);
  if (!row || lineInfo.text.length === 0 || !row.content.firstChild) {
    return lineInfo.from;
  }

  const boundaries: number[] = [];
  for (let col = 0; col < lineInfo.text.length;) {
    boundaries.push(col);
    col += codeUnitStepAt(lineInfo.text, col);
  }
  boundaries.push(lineInfo.text.length);

  let low = 0;
  let high = boundaries.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const column = boundaries[mid]!;
    const rect = measureTextOffsetRect({
      text,
      offset: lineInfo.from + column,
      activeByLine,
      lineHeight,
    });
    const midX = rect ? rect.left + rect.width / 2 : spacerRect.left;
    if (clientX > midX) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return lineInfo.from + boundaries[low]!;
}
