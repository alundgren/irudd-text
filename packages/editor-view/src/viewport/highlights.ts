import { normalizeSelection, type SelectionRange, type Text } from "@irudd-text/core";
import type { VisibleLineRange } from "./visible-range.ts";

const SELECTION_HIGHLIGHT_NAME = "irudd-selection";
const COMPOSITION_HIGHLIGHT_NAME = "irudd-composition";

export interface LineContentRow {
  readonly content: HTMLSpanElement;
}

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

type HighlightConstructor = new (...ranges: AbstractRange[]) => unknown;

function getHighlightApi():
  | {
      readonly registry: HighlightRegistryLike;
      readonly HighlightCtor: HighlightConstructor;
    }
  | undefined {
  const cssGlobal = (
    globalThis as { readonly CSS?: { readonly highlights?: HighlightRegistryLike } }
  ).CSS;
  const highlightCtor = (globalThis as { readonly Highlight?: HighlightConstructor }).Highlight;
  if (!cssGlobal?.highlights || !highlightCtor) {
    return undefined;
  }
  return { registry: cssGlobal.highlights, HighlightCtor: highlightCtor };
}

function createRangesForSpan(
  text: Text,
  activeByLine: ReadonlyMap<number, LineContentRow>,
  visibleRange: VisibleLineRange,
  from: number,
  to: number,
): Range[] {
  if (to <= from) {
    return [];
  }
  const ranges: Range[] = [];
  const startLine = Math.max(visibleRange.renderStartLine, text.lineAt(from).number);
  const endLine = Math.min(visibleRange.renderEndLine, text.lineAt(to).number);
  for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
    const row = activeByLine.get(lineNumber);
    const textNode = row?.content.firstChild;
    if (!row || !textNode || textNode.nodeType !== Node.TEXT_NODE) {
      continue;
    }
    const info = text.line(lineNumber);
    const localStart = Math.max(0, from - info.from);
    const localEnd = Math.min(info.text.length, to - info.from);
    if (localEnd <= localStart) {
      continue;
    }
    const domRange = document.createRange();
    domRange.setStart(textNode, localStart);
    domRange.setEnd(textNode, localEnd);
    ranges.push(domRange);
  }
  return ranges;
}

export function paintEditorHighlights(options: {
  readonly text: Text;
  readonly activeByLine: ReadonlyMap<number, LineContentRow>;
  readonly visibleRange: VisibleLineRange;
  readonly selection: SelectionRange;
  readonly compositionRange?: { readonly from: number; readonly to: number } | undefined;
}): void {
  const api = getHighlightApi();
  if (!api) {
    return;
  }
  const normalized = normalizeSelection(options.selection);
  const selectionRanges = createRangesForSpan(
    options.text,
    options.activeByLine,
    options.visibleRange,
    normalized.from,
    normalized.to,
  );
  if (selectionRanges.length > 0) {
    api.registry.set(SELECTION_HIGHLIGHT_NAME, new api.HighlightCtor(...selectionRanges));
  } else {
    api.registry.delete(SELECTION_HIGHLIGHT_NAME);
  }

  const comp = options.compositionRange;
  if (comp && comp.to > comp.from) {
    const compRanges = createRangesForSpan(
      options.text,
      options.activeByLine,
      options.visibleRange,
      comp.from,
      comp.to,
    );
    if (compRanges.length > 0) {
      api.registry.set(COMPOSITION_HIGHLIGHT_NAME, new api.HighlightCtor(...compRanges));
    } else {
      api.registry.delete(COMPOSITION_HIGHLIGHT_NAME);
    }
  } else {
    api.registry.delete(COMPOSITION_HIGHLIGHT_NAME);
  }
}

export function clearEditorHighlights(): void {
  const api = getHighlightApi();
  if (!api) {
    return;
  }
  api.registry.delete(SELECTION_HIGHLIGHT_NAME);
  api.registry.delete(COMPOSITION_HIGHLIGHT_NAME);
}
