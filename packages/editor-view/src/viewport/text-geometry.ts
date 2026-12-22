import type { Text } from "@irudd-text/core";
import { codeUnitStepAt, snapToCodePointBoundary } from "../code-point.ts";
import type { LineContentRow } from "./highlights.ts";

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
  const textNode = row.content.firstChild;
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
    const rect = row.content.getBoundingClientRect();
    return new DOMRect(rect.left, rect.top, 0, lineHeight);
  }
  const domRange = document.createRange();
  if (column < lineInfo.text.length) {
    const step = codeUnitStepAt(lineInfo.text, column);
    domRange.setStart(textNode, column);
    domRange.setEnd(textNode, column + step);
    const rects = domRange.getClientRects();
    if (rects.length > 0) {
      const first = rects[0]!;
      return new DOMRect(first.left, first.top, first.width, lineHeight);
    }
  }
  domRange.setStart(textNode, column);
  domRange.setEnd(textNode, column);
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
  if (!row) {
    return lineInfo.from;
  }
  const textNode = row.content.firstChild;
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE || lineInfo.text.length === 0) {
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
