import type { SelectionRange, Text } from "@irudd-text/core";

const DEFAULT_PADDING_LINES = 6;
const RECENTER_MARGIN_LINES = 8;

export interface EditContextWindow {
  readonly startLine: number;
  readonly endLine: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly text: string;
}

export function computeEditWindow(
  text: Text,
  selection: SelectionRange,
  paddingLines: number = DEFAULT_PADDING_LINES,
): EditContextWindow {
  const clampedHead = Math.max(0, Math.min(text.length, selection.head));
  const headLine = text.lineAt(clampedHead).number;
  const startLine = Math.max(1, headLine - paddingLines);
  const endLine = Math.min(text.lines, headLine + paddingLines);
  const startOffset = text.line(startLine).from;
  const endOffset = text.line(endLine).to;
  return {
    startLine,
    endLine,
    startOffset,
    endOffset,
    text: text.slice(startOffset, endOffset),
  };
}

export function selectionFitsInWindow(
  selection: SelectionRange,
  window: EditContextWindow,
): boolean {
  const from = Math.min(selection.anchor, selection.head);
  const to = Math.max(selection.anchor, selection.head);
  return from >= window.startOffset && to <= window.endOffset;
}

export function shouldRecenterWindow(
  text: Text,
  selection: SelectionRange,
  current: EditContextWindow,
): boolean {
  const clampedHead = Math.max(0, Math.min(text.length, selection.head));
  const headLine = text.lineAt(clampedHead).number;
  if (clampedHead < current.startOffset || clampedHead > current.endOffset) {
    return true;
  }
  const margin = Math.min(
    RECENTER_MARGIN_LINES,
    Math.max(1, Math.floor((current.endLine - current.startLine) / 4)),
  );
  if (current.startLine > 1 && headLine - current.startLine < margin) {
    return true;
  }
  if (current.endLine < text.lines && current.endLine - headLine < margin) {
    return true;
  }
  return false;
}

export function toWindowOffset(docOffset: number, window: EditContextWindow): number {
  return Math.max(0, Math.min(window.text.length, docOffset - window.startOffset));
}

export function toDocumentOffset(windowOffset: number, window: EditContextWindow): number {
  return window.startOffset + Math.max(0, Math.min(window.text.length, windowOffset));
}
