import { normalizeSelection, type SelectionRange, type Text } from "@irudd-text/core";

const DEFAULT_PADDING_LINES = 30;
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
  const normalized = normalizeSelection(selection);
  const fromLine = text.lineAt(Math.max(0, Math.min(text.length, normalized.from))).number;
  const toLine = text.lineAt(Math.max(0, Math.min(text.length, normalized.to))).number;
  const startLine = Math.max(1, fromLine - paddingLines);
  const endLine = Math.min(text.lines, toLine + paddingLines);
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

export function shouldRecenterWindow(
  text: Text,
  selection: SelectionRange,
  current: EditContextWindow,
): boolean {
  const normalized = normalizeSelection(selection);
  const fromLine = text.lineAt(Math.max(0, Math.min(text.length, normalized.from))).number;
  const toLine = text.lineAt(Math.max(0, Math.min(text.length, normalized.to))).number;
  if (normalized.from < current.startOffset || normalized.to > current.endOffset) {
    return true;
  }
  if (current.startLine > 1 && fromLine - current.startLine < RECENTER_MARGIN_LINES) {
    return true;
  }
  if (current.endLine < text.lines && current.endLine - toLine < RECENTER_MARGIN_LINES) {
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
