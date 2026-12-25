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
  readonly lineNumber: number;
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

type StaticRangeConstructor = new (init: {
  readonly startContainer: Node;
  readonly startOffset: number;
  readonly endContainer: Node;
  readonly endOffset: number;
}) => AbstractRange;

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
): AbstractRange | undefined {
  const textNode = row?.content.firstChild;
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE || to <= from) {
    return undefined;
  }
  const length = textNode.textContent?.length ?? 0;
  if (from >= length) {
    return undefined;
  }
  const clampedEnd = Math.min(to, length);
  const StaticRangeCtor = (globalThis as { readonly StaticRange?: StaticRangeConstructor })
    .StaticRange;
  if (StaticRangeCtor) {
    return new StaticRangeCtor({
      startContainer: textNode,
      startOffset: from,
      endContainer: textNode,
      endOffset: clampedEnd,
    });
  }
  const range = document.createRange();
  range.setStart(textNode, from);
  range.setEnd(textNode, clampedEnd);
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
  readonly ranges: readonly (readonly [string, AbstractRange])[];
}

export class HighlightPainter {
  private readonly rangesByLayer = new Map<string, AbstractRange[]>();
  private readonly colouredRows = new Map<LineContentRow, ColouredRow>();

  paint(options: PaintOptions): void {
    const selectionSpan = normalizeSelection(options.selection);
    const hasSelection = selectionSpan.to > selectionSpan.from;
    const hasComposition =
      options.compositionRange !== undefined &&
      options.compositionRange.to > options.compositionRange.from;
    const hasFound = options.found !== undefined && options.found.spans.length > 0;
    if (hasSelection || hasComposition || hasFound) {
      const next = new Map<string, AbstractRange[]>();
      const addSpan = (layer: string, span: TextSpan | undefined): void => {
        const ranges = span ? this.createRanges(options, span) : [];
        if (ranges.length > 0) {
          const existing = next.get(layer);
          if (existing) {
            existing.push(...ranges);
          } else {
            next.set(layer, ranges);
          }
        }
      };
      if (hasSelection) {
        addSpan(SELECTION_LAYER, selectionSpan);
      }
      if (hasComposition) {
        addSpan(COMPOSITION_LAYER, options.compositionRange);
      }
      if (hasFound) {
        this.addFoundText(options, addSpan);
      }
      this.replaceRanges(next);
    } else if (this.rangesByLayer.size > 0) {
      this.clearLayerRanges();
    }
    this.colourRows(options);
  }

  clear(): void {
    for (const row of this.colouredRows.keys()) {
      this.removeColours(row);
    }
    this.clearLayerRanges();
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
      if (this.colouredRows.size > 0) {
        for (const row of this.colouredRows.keys()) {
          this.removeColours(row);
        }
      }
      return;
    }
    for (const row of this.colouredRows.keys()) {
      if (activeByLine.get(row.lineNumber) !== row) {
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
  ): readonly (readonly [string, AbstractRange])[] {
    const ranges: (readonly [string, AbstractRange])[] = [];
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

  private createRanges(options: PaintOptions, span: TextSpan): AbstractRange[] {
    const { text, visibleRange, activeByLine } = options;
    if (span.to <= span.from) {
      return [];
    }
    const ranges: AbstractRange[] = [];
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

  private clearLayerRanges(): void {
    for (const [layer, ranges] of this.rangesByLayer) {
      const highlight = getSharedHighlight(layer);
      for (const range of ranges) {
        highlight?.delete(range);
      }
    }
    this.rangesByLayer.clear();
  }

  private replaceRanges(next: ReadonlyMap<string, AbstractRange[]>): void {
    this.clearLayerRanges();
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
