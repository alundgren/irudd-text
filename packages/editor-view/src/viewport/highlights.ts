import { normalizeSelection, type SelectionRange, type Text } from "@irudd-text/core";
import type { SyntaxLines } from "../syntax/line-states.ts";
import type { Token } from "../syntax/tokens.ts";
import type { VisibleLineRange } from "./visible-range.ts";

const HIGHLIGHT_NAME_PREFIX = "irudd-";
const SELECTION_LAYER = "selection";
const COMPOSITION_LAYER = "composition";
const FOUND_LAYER = "found";
const FOUND_CURRENT_LAYER = "found-current";
const LAYER_PRIORITIES: Readonly<Record<string, number>> = {
  [FOUND_LAYER]: 1,
  [FOUND_CURRENT_LAYER]: 2,
  [SELECTION_LAYER]: 3,
  [COMPOSITION_LAYER]: 4,
};

export interface LineContentRow {
  readonly content: HTMLSpanElement;
}

export interface TextSpan {
  readonly from: number;
  readonly to: number;
}

export interface FoundText {
  readonly spans: readonly TextSpan[];
  readonly currentIndex: number;
}

interface SharedHighlight {
  priority: number;
  add(range: AbstractRange): unknown;
  delete(range: AbstractRange): unknown;
}

interface HighlightRegistryLike {
  get(name: string): SharedHighlight | undefined;
  set(name: string, highlight: SharedHighlight): void;
}

type HighlightConstructor = new (...ranges: AbstractRange[]) => SharedHighlight;

export function highlightNameOf(layer: string): string {
  return `${HIGHLIGHT_NAME_PREFIX}${layer}`;
}

function getSharedHighlight(layer: string): SharedHighlight | undefined {
  const registry = (
    globalThis as { readonly CSS?: { readonly highlights?: HighlightRegistryLike } }
  ).CSS?.highlights;
  const HighlightCtor = (globalThis as { readonly Highlight?: HighlightConstructor }).Highlight;
  if (!registry || !HighlightCtor) {
    return undefined;
  }
  const name = highlightNameOf(layer);
  const existing = registry.get(name);
  if (existing) {
    return existing;
  }
  const created = new HighlightCtor();
  created.priority = LAYER_PRIORITIES[layer] ?? 0;
  registry.set(name, created);
  return created;
}

function createLineRange(
  row: LineContentRow | undefined,
  from: number,
  to: number,
): Range | undefined {
  const textNode = row?.content.firstChild;
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE || to <= from) {
    return undefined;
  }
  const length = textNode.textContent?.length ?? 0;
  if (from >= length) {
    return undefined;
  }
  const range = document.createRange();
  range.setStart(textNode, from);
  range.setEnd(textNode, Math.min(to, length));
  return range;
}

export interface PaintOptions {
  readonly text: Text;
  readonly activeByLine: ReadonlyMap<number, LineContentRow>;
  readonly visibleRange: VisibleLineRange;
  readonly selection: SelectionRange;
  readonly compositionRange?: TextSpan | undefined;
  readonly found?: FoundText | undefined;
  readonly syntax?: SyntaxLines | undefined;
}

interface ColouredRow {
  readonly textNode: ChildNode | null;
  readonly tokens: readonly Token[];
  readonly ranges: readonly (readonly [string, Range])[];
}

export class HighlightPainter {
  private readonly rangesByLayer = new Map<string, Range[]>();
  private readonly colouredRows = new Map<LineContentRow, ColouredRow>();

  paint(options: PaintOptions): void {
    const next = new Map<string, Range[]>();
    const addSpan = (layer: string, span: TextSpan | undefined): void => {
      const ranges = span ? this.createRanges(options, span) : [];
      next.set(layer, [...(next.get(layer) ?? []), ...ranges]);
    };
    addSpan(SELECTION_LAYER, normalizeSelection(options.selection));
    addSpan(COMPOSITION_LAYER, options.compositionRange);
    this.addFoundText(options, addSpan);
    this.replaceRanges(next);
    this.colourRows(options);
  }

  clear(): void {
    for (const row of this.colouredRows.keys()) {
      this.removeColours(row);
    }
    this.replaceRanges(new Map());
  }

  private addFoundText(
    options: PaintOptions,
    addSpan: (layer: string, span: TextSpan) => void,
  ): void {
    const { found, text, visibleRange } = options;
    if (!found) {
      return;
    }
    const firstOffset = text.line(visibleRange.renderStartLine).from;
    const lastOffset = text.line(visibleRange.renderEndLine).to;
    for (const [index, span] of found.spans.entries()) {
      if (span.from > lastOffset) {
        return;
      }
      if (span.to >= firstOffset) {
        addSpan(index === found.currentIndex ? FOUND_CURRENT_LAYER : FOUND_LAYER, span);
      }
    }
  }

  private colourRows({ syntax, activeByLine, text }: PaintOptions): void {
    if (!syntax) {
      return;
    }
    const activeRows = new Set(activeByLine.values());
    for (const row of this.colouredRows.keys()) {
      if (!activeRows.has(row)) {
        this.removeColours(row);
      }
    }
    for (const [lineNumber, row] of activeByLine) {
      const tokens = syntax.tokensOfLine(text, lineNumber);
      const textNode = row.content.firstChild;
      const coloured = this.colouredRows.get(row);
      if (coloured?.tokens !== tokens || coloured.textNode !== textNode) {
        this.removeColours(row);
        this.colouredRows.set(row, { textNode, tokens, ranges: this.colourRow(row, tokens) });
      }
    }
  }

  private colourRow(
    row: LineContentRow,
    tokens: readonly Token[],
  ): readonly (readonly [string, Range])[] {
    const ranges: (readonly [string, Range])[] = [];
    for (const token of tokens) {
      const range = createLineRange(row, token.from, token.to);
      if (range) {
        getSharedHighlight(token.kind)?.add(range);
        ranges.push([token.kind, range]);
      }
    }
    return ranges;
  }

  private removeColours(row: LineContentRow): void {
    for (const [kind, range] of this.colouredRows.get(row)?.ranges ?? []) {
      getSharedHighlight(kind)?.delete(range);
    }
    this.colouredRows.delete(row);
  }

  private createRanges(options: PaintOptions, span: TextSpan): Range[] {
    const { text, visibleRange, activeByLine } = options;
    if (span.to <= span.from) {
      return [];
    }
    const ranges: Range[] = [];
    const startLine = Math.max(visibleRange.renderStartLine, text.lineAt(span.from).number);
    const endLine = Math.min(
      visibleRange.renderEndLine,
      text.lineAt(Math.min(text.length, span.to)).number,
    );
    for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
      const info = text.line(lineNumber);
      const range = createLineRange(
        activeByLine.get(lineNumber),
        Math.max(0, span.from - info.from),
        Math.min(info.text.length, span.to - info.from),
      );
      if (range) {
        ranges.push(range);
      }
    }
    return ranges;
  }

  private replaceRanges(next: ReadonlyMap<string, Range[]>): void {
    for (const [layer, ranges] of this.rangesByLayer) {
      const highlight = getSharedHighlight(layer);
      for (const range of ranges) {
        highlight?.delete(range);
      }
    }
    this.rangesByLayer.clear();
    for (const [layer, ranges] of next) {
      const highlight = getSharedHighlight(layer);
      if (highlight && ranges.length > 0) {
        for (const range of ranges) {
          highlight.add(range);
        }
        this.rangesByLayer.set(layer, ranges);
      }
    }
  }
}
