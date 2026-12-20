import { normalizeSelection, type SelectionRange, type Text } from "@irudd-text/core";
import { snapToCodePointBoundary } from "./controller.ts";

const DEFAULT_OVERSCAN_LINES = 8;
const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;

export interface VisibleLineRange {
  readonly firstVisibleLine: number;
  readonly lastVisibleLine: number;
  readonly renderStartLine: number;
  readonly renderEndLine: number;
}

export function computeVisibleLineRange(options: {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly lineHeight: number;
  readonly totalLines: number;
  readonly overscanLines?: number | undefined;
}): VisibleLineRange {
  const safeLineHeight = Math.max(1, options.lineHeight);
  const overscan = options.overscanLines ?? DEFAULT_OVERSCAN_LINES;
  const firstVisibleLine = Math.max(
    1,
    Math.min(options.totalLines, Math.floor(Math.max(0, options.scrollTop) / safeLineHeight) + 1),
  );
  const visibleCount = Math.max(
    1,
    Math.ceil(Math.max(safeLineHeight, options.viewportHeight) / safeLineHeight),
  );
  const lastVisibleLine = Math.min(options.totalLines, firstVisibleLine + visibleCount - 1);
  const renderStartLine = Math.max(1, firstVisibleLine - overscan);
  const renderEndLine = Math.min(options.totalLines, lastVisibleLine + overscan);
  return { firstVisibleLine, lastVisibleLine, renderStartLine, renderEndLine };
}

interface PooledRow {
  readonly container: HTMLDivElement;
  readonly gutter: HTMLSpanElement;
  readonly content: HTMLSpanElement;
  lineNumber: number;
  lastText: string;
  visible: boolean;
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

function codeUnitStepAt(lineText: string, column: number): number {
  if (
    column + 1 < lineText.length &&
    lineText.charCodeAt(column) >= HIGH_SURROGATE_START &&
    lineText.charCodeAt(column) <= HIGH_SURROGATE_END &&
    lineText.charCodeAt(column + 1) >= LOW_SURROGATE_START &&
    lineText.charCodeAt(column + 1) <= LOW_SURROGATE_END
  ) {
    return 2;
  }
  return 1;
}

export class PooledLineRenderer {
  private readonly host: HTMLElement;
  private readonly spacer: HTMLDivElement;
  private readonly rowsLayer: HTMLDivElement;
  private readonly caretElement: HTMLDivElement;
  private readonly lineHeight: number;
  private readonly pool: PooledRow[] = [];
  private readonly activeByLine = new Map<number, PooledRow>();
  private lastTotalHeight = 0;
  private lastVisibleRange: VisibleLineRange = {
    firstVisibleLine: 1,
    lastVisibleLine: 1,
    renderStartLine: 1,
    renderEndLine: 1,
  };

  constructor(host: HTMLElement, lineHeight: number) {
    this.host = host;
    this.lineHeight = lineHeight;

    this.spacer = document.createElement("div");
    this.spacer.className = "irudd-editor-spacer";
    this.spacer.style.position = "relative";
    this.spacer.style.minWidth = "100%";

    this.rowsLayer = document.createElement("div");
    this.rowsLayer.className = "irudd-editor-rows";
    this.rowsLayer.style.position = "absolute";
    this.rowsLayer.style.top = "0";
    this.rowsLayer.style.left = "0";
    this.rowsLayer.style.right = "0";

    this.caretElement = document.createElement("div");
    this.caretElement.className = "irudd-editor-caret";
    this.caretElement.style.position = "absolute";
    this.caretElement.style.width = "2px";
    this.caretElement.style.height = `${lineHeight}px`;
    this.caretElement.style.pointerEvents = "none";
    this.caretElement.style.display = "none";

    this.spacer.appendChild(this.rowsLayer);
    this.spacer.appendChild(this.caretElement);
    this.host.appendChild(this.spacer);
  }

  get visibleRange(): VisibleLineRange {
    return this.lastVisibleRange;
  }

  render(options: {
    readonly text: Text;
    readonly selection: SelectionRange;
    readonly compositionRange?: { readonly from: number; readonly to: number } | undefined;
    readonly focused: boolean;
  }): VisibleLineRange {
    const { text, selection, compositionRange, focused } = options;
    const totalHeight = Math.max(this.lineHeight, text.lines * this.lineHeight);
    if (totalHeight !== this.lastTotalHeight) {
      this.spacer.style.height = `${totalHeight}px`;
      this.lastTotalHeight = totalHeight;
    }

    const effectiveScrollTop = Math.max(0, this.host.scrollTop - this.spacer.offsetTop);
    const range = computeVisibleLineRange({
      scrollTop: effectiveScrollTop,
      viewportHeight: this.host.clientHeight || this.lineHeight * 30,
      lineHeight: this.lineHeight,
      totalLines: text.lines,
    });
    this.lastVisibleRange = range;

    const neededRows = range.renderEndLine - range.renderStartLine + 1;
    this.ensurePoolSize(neededRows);
    this.activeByLine.clear();

    for (let index = 0; index < this.pool.length; index++) {
      const row = this.pool[index]!;
      const lineNumber = range.renderStartLine + index;
      if (lineNumber > range.renderEndLine) {
        if (row.visible) {
          row.lineNumber = -1;
          row.visible = false;
          row.container.style.display = "none";
        }
        continue;
      }
      const lineInfo = text.line(lineNumber);
      if (!row.visible) {
        row.visible = true;
        row.container.style.display = "flex";
      }
      if (row.lineNumber !== lineNumber) {
        row.lineNumber = lineNumber;
        row.container.style.transform = `translateY(${(lineNumber - 1) * this.lineHeight}px)`;
        row.gutter.textContent = String(lineNumber);
      }
      if (row.lastText !== lineInfo.text) {
        row.lastText = lineInfo.text;
        row.content.textContent = lineInfo.text;
      }
      this.activeByLine.set(lineNumber, row);
    }

    this.updateHighlights(text, selection, compositionRange);
    this.updateCaret(text, selection, focused);
    return range;
  }

  measureOffsetRect(text: Text, offset: number): DOMRect | undefined {
    const clamped = snapToCodePointBoundary(text.toString(), offset);
    const lineInfo = text.lineAt(clamped);
    const row = this.activeByLine.get(lineInfo.number);
    if (!row) {
      return undefined;
    }
    const column = Math.max(0, Math.min(lineInfo.text.length, clamped - lineInfo.from));
    const textNode = row.content.firstChild;
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
      const rect = row.content.getBoundingClientRect();
      return new DOMRect(rect.left, rect.top, 0, this.lineHeight);
    }
    const domRange = document.createRange();
    if (column < lineInfo.text.length) {
      const step = codeUnitStepAt(lineInfo.text, column);
      domRange.setStart(textNode, column);
      domRange.setEnd(textNode, column + step);
      const rects = domRange.getClientRects();
      if (rects.length > 0) {
        const first = rects[0]!;
        return new DOMRect(first.left, first.top, first.width, this.lineHeight);
      }
    }
    domRange.setStart(textNode, column);
    domRange.setEnd(textNode, column);
    const rects = domRange.getClientRects();
    if (rects.length > 0) {
      const first = rects[0]!;
      return new DOMRect(first.left, first.top, 0, this.lineHeight);
    }
    const contentRect = row.content.getBoundingClientRect();
    return new DOMRect(contentRect.right, contentRect.top, 0, this.lineHeight);
  }

  hitTestPointToOffset(text: Text, clientX: number, clientY: number): number {
    const spacerRect = this.spacer.getBoundingClientRect();
    const relativeY = clientY - spacerRect.top;
    const lineNumber = Math.max(
      1,
      Math.min(text.lines, Math.floor(relativeY / this.lineHeight) + 1),
    );
    const lineInfo = text.line(lineNumber);
    const row = this.activeByLine.get(lineNumber);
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
      const rect = this.measureOffsetRect(text, lineInfo.from + column);
      const midX = rect ? rect.left + rect.width / 2 : spacerRect.left;
      if (clientX > midX) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    return lineInfo.from + boundaries[low]!;
  }

  ensureOffsetVisible(text: Text, offset: number, align: "nearest" | "center" = "nearest"): void {
    const lineInfo = text.lineAt(Math.max(0, Math.min(text.length, offset)));
    const lineTop = this.spacer.offsetTop + (lineInfo.number - 1) * this.lineHeight;
    const lineBottom = lineTop + this.lineHeight;
    const viewHeight = this.host.clientHeight;
    if (align === "center" && viewHeight > 0) {
      this.host.scrollTop = Math.max(0, lineTop - Math.floor(viewHeight / 2));
      return;
    }
    const viewTop = this.host.scrollTop;
    const viewBottom = viewTop + viewHeight;
    if (lineTop < viewTop) {
      this.host.scrollTop = lineTop;
    } else if (lineBottom > viewBottom) {
      this.host.scrollTop = Math.max(0, lineBottom - viewHeight);
    }
  }

  destroy(): void {
    const api = getHighlightApi();
    if (api) {
      api.registry.delete("irudd-selection");
      api.registry.delete("irudd-composition");
    }
    this.spacer.remove();
  }

  private ensurePoolSize(needed: number): void {
    while (this.pool.length < needed) {
      const container = document.createElement("div");
      container.className = "irudd-editor-row";
      container.style.position = "absolute";
      container.style.top = "0";
      container.style.left = "0";
      container.style.right = "0";
      container.style.height = `${this.lineHeight}px`;
      container.style.lineHeight = `${this.lineHeight}px`;
      container.style.display = "none";
      container.style.whiteSpace = "pre";

      const gutter = document.createElement("span");
      gutter.className = "irudd-editor-gutter";
      gutter.style.display = "inline-block";
      gutter.style.minWidth = "4ch";
      gutter.style.paddingRight = "1ch";
      gutter.style.textAlign = "right";
      gutter.style.userSelect = "none";

      const content = document.createElement("span");
      content.className = "irudd-editor-line-text";

      container.appendChild(gutter);
      container.appendChild(content);
      this.rowsLayer.appendChild(container);
      this.pool.push({
        container,
        gutter,
        content,
        lineNumber: -1,
        lastText: "",
        visible: false,
      });
    }
  }

  private createRangesForSpan(text: Text, from: number, to: number): Range[] {
    if (to <= from) {
      return [];
    }
    const ranges: Range[] = [];
    const startLine = Math.max(this.lastVisibleRange.renderStartLine, text.lineAt(from).number);
    const endLine = Math.min(this.lastVisibleRange.renderEndLine, text.lineAt(to).number);
    for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
      const row = this.activeByLine.get(lineNumber);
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

  private updateHighlights(
    text: Text,
    selection: SelectionRange,
    compositionRange?: { readonly from: number; readonly to: number },
  ): void {
    const api = getHighlightApi();
    if (!api) {
      return;
    }
    const normalized = normalizeSelection(selection);
    const selectionRanges = this.createRangesForSpan(text, normalized.from, normalized.to);
    if (selectionRanges.length > 0) {
      api.registry.set("irudd-selection", new api.HighlightCtor(...selectionRanges));
    } else {
      api.registry.delete("irudd-selection");
    }

    if (compositionRange && compositionRange.to > compositionRange.from) {
      const compRanges = this.createRangesForSpan(text, compositionRange.from, compositionRange.to);
      if (compRanges.length > 0) {
        api.registry.set("irudd-composition", new api.HighlightCtor(...compRanges));
      } else {
        api.registry.delete("irudd-composition");
      }
    } else {
      api.registry.delete("irudd-composition");
    }
  }

  private updateCaret(text: Text, selection: SelectionRange, focused: boolean): void {
    if (!focused) {
      this.caretElement.style.display = "none";
      return;
    }
    const caretRect = this.measureOffsetRect(text, selection.head);
    if (!caretRect) {
      this.caretElement.style.display = "none";
      return;
    }
    const spacerRect = this.spacer.getBoundingClientRect();
    this.caretElement.style.display = "block";
    this.caretElement.style.transform = `translate(${caretRect.left - spacerRect.left}px, ${caretRect.top - spacerRect.top}px)`;
  }
}
