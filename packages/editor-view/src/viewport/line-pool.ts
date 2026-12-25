import type { SelectionRange, Text } from "@irudd-text/core";
import type { SyntaxLines } from "../syntax/line-states.ts";
import { FarPicture } from "./far-picture.ts";
import { gutterColumnsFor, setGutterColumns, styleGutter } from "./gutter.ts";
import { HighlightPainter, type FoundText } from "./highlights.ts";
import { HORIZONTAL_REVEAL_MARGIN_PX, computeRevealScrollLeft } from "./horizontal-reveal.ts";
import { hitTestTextPointToOffset, measureTextOffsetRect } from "./text-geometry.ts";
import { computeVisibleLineRange, type VisibleLineRange } from "./visible-range.ts";

const CURRENT_LINE_ATTRIBUTE = "data-current-line";
const CARET_WIDTH_PX = 2;
const CARET_RADIUS_PX = 1;
const DEFAULT_CARET_COLOR = "#000000";
const CARET_BLINK_INTERVAL_MS = 550;
const ROW_REORDER_SETTLE_MS = 150;

interface PooledRow {
  readonly container: HTMLDivElement;
  readonly gutter: HTMLSpanElement;
  readonly content: HTMLSpanElement;
  lineNumber: number;
  lastText: string;
  visible: boolean;
}

export type RevealAlign = "nearest" | "center";

function scaleFromRect(element: HTMLElement, rect: DOMRect): number {
  const laidOutWidth = element.offsetWidth;
  return laidOutWidth > 0 && rect.width > 0 ? rect.width / laidOutWidth : 1;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function readVisibleLines(text: Text, startLine: number, endLine: number): readonly string[] {
  const firstFrom = text.line(startLine).from;
  const lastTo = text.line(endLine).to;
  return text.slice(firstFrom, lastTo).split("\n");
}

export class PooledLineRenderer {
  private readonly host: HTMLElement;
  private readonly spacer: HTMLDivElement;
  private readonly rowsLayer: HTMLDivElement;
  private readonly caretElement: HTMLCanvasElement;
  private readonly caretContext: CanvasRenderingContext2D | null;
  private readonly painter = new HighlightPainter();
  private readonly picture: FarPicture;
  private pictureResolution: number | undefined;
  private lineHeight: number;
  private readonly pool: PooledRow[] = [];
  private readonly activeByLine = new Map<number, PooledRow>();
  private lastRenderedText: Text | undefined;
  private lastTotalHeight = 0;
  private lastGutterColumns = 0;
  private lastMarkedRow: PooledRow | undefined;
  private lastHostMarked = false;
  private lastCurrentLineTop: number | undefined;
  private lastCurrentLineHeight: number | undefined;
  private lastCaretRect: DOMRect | undefined;
  private caretBlinkTimer: ReturnType<typeof setInterval> | undefined;
  private caretBlinkVisible = true;
  private caretPaintedVisible = false;
  private caretShown = false;
  private caretColor = DEFAULT_CARET_COLOR;
  private caretBackingWidth = 0;
  private caretBackingHeight = 0;
  private caretRadiusBackingPx = 0;
  private rowReorderTimer: ReturnType<typeof setTimeout> | undefined;
  private rowsOutOfOrder = false;
  private pendingHorizontalRevealOffset: number | undefined;
  private revealOnceSized: { readonly offset: number; readonly align: RevealAlign } | undefined;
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
    this.rowsLayer.style.minHeight = "100%";

    this.caretElement = document.createElement("canvas");
    this.caretElement.className = "irudd-editor-caret";
    this.caretElement.width = 0;
    this.caretElement.height = 0;
    this.caretElement.setAttribute("aria-hidden", "true");
    this.caretElement.style.position = "absolute";
    this.caretElement.style.top = "0";
    this.caretElement.style.left = "0";
    this.caretElement.style.width = `${CARET_WIDTH_PX}px`;
    this.caretElement.style.height = `${lineHeight}px`;
    this.caretElement.style.pointerEvents = "none";
    this.caretElement.style.display = "none";
    this.caretContext =
      typeof this.caretElement.getContext === "function"
        ? this.caretElement.getContext("2d")
        : null;

    this.spacer.appendChild(this.rowsLayer);
    this.picture = new FarPicture(host, this.spacer);
    this.spacer.appendChild(this.caretElement);
    this.host.appendChild(this.spacer);
  }

  get textElement(): HTMLElement {
    return this.rowsLayer;
  }

  get contentElement(): HTMLElement {
    return this.spacer;
  }

  get lastMeasuredCaretRect(): DOMRect | undefined {
    return this.lastCaretRect;
  }

  setLineHeight(lineHeight: number): void {
    this.lineHeight = lineHeight;
    this.caretElement.style.height = `${lineHeight}px`;
    this.lastTotalHeight = 0;
    this.lastRenderedText = undefined;
    for (const row of this.pool) {
      row.lineNumber = -1;
      row.container.style.height = `${lineHeight}px`;
      row.container.style.lineHeight = `${lineHeight}px`;
    }
  }

  setPictured(resolution: number | undefined): void {
    this.pictureResolution = resolution;
  }

  setSpaceBelow(pixels: number): void {
    this.spacer.style.marginBottom = `${pixels}px`;
  }

  get visibleRange(): VisibleLineRange {
    return this.lastVisibleRange;
  }

  prepareHeight(text: Text): void {
    const totalHeight = Math.max(this.lineHeight, text.lines * this.lineHeight);
    if (totalHeight !== this.lastTotalHeight) {
      this.spacer.style.height = `${totalHeight}px`;
      this.lastTotalHeight = totalHeight;
    }
  }

  render(options: {
    readonly text: Text;
    readonly selection: SelectionRange;
    readonly compositionRange?: { readonly from: number; readonly to: number } | undefined;
    readonly focused: boolean;
    readonly found?: FoundText | undefined;
    readonly syntax?: SyntaxLines | undefined;
    readonly keepBlink?: boolean | undefined;
    readonly scrollLeft?: number | undefined;
  }): VisibleLineRange {
    const { text, selection, compositionRange, focused, found, syntax, keepBlink, scrollLeft } =
      options;
    this.prepareHeight(text);
    const gutterColumns = gutterColumnsFor(text.lines);
    if (gutterColumns !== this.lastGutterColumns) {
      setGutterColumns(this.rowsLayer, gutterColumns);
      this.lastGutterColumns = gutterColumns;
    }

    if (this.revealOnceSized) {
      this.ensureOffsetVisible(text, this.revealOnceSized.offset, this.revealOnceSized.align);
    }
    const spacerOffsetTop = this.spacer.offsetTop;
    const effectiveScrollTop = Math.max(0, this.host.scrollTop - spacerOffsetTop);
    const range = computeVisibleLineRange({
      scrollTop: effectiveScrollTop,
      viewportHeight: this.host.clientHeight || this.lineHeight * 30,
      lineHeight: this.lineHeight,
      totalLines: text.lines,
    });
    this.lastVisibleRange = range;

    if (this.pictureResolution === undefined) {
      this.picture.hide();
      this.renderRows(text, range);
    } else {
      this.activeByLine.clear();
      this.hideAllRows();
      this.lastRenderedText = undefined;
      const { lineHeight, pictureResolution: resolution } = this;
      this.picture.show({ text, range, syntax, lineHeight, resolution });
    }
    if (scrollLeft !== undefined && this.host.scrollLeft !== scrollLeft) {
      this.host.scrollLeft = scrollLeft;
    }

    this.painter.paint({
      text,
      activeByLine: this.activeByLine,
      visibleRange: this.lastVisibleRange,
      selection,
      compositionRange,
      found,
      syntax,
    });
    this.markCurrentLine(text, selection, focused, spacerOffsetTop);
    let measuredCaret = this.measureActiveCaret(text, selection, focused);
    if (this.revealPendingOffsetHorizontally(text, selection.head, measuredCaret)) {
      measuredCaret = this.measureActiveCaret(text, selection, focused);
    }
    this.updateCaret(text, selection, focused, measuredCaret, keepBlink ?? false);
    return range;
  }

  private renderRows(text: Text, range: VisibleLineRange): void {
    const { renderStartLine, renderEndLine } = range;
    const neededRows = renderEndLine - renderStartLine + 1;
    this.ensurePoolSize(neededRows);

    const sameText = text === this.lastRenderedText;
    this.lastRenderedText = text;
    const freeRows: PooledRow[] = [];
    this.activeByLine.clear();
    for (const row of this.pool) {
      if (row.visible && row.lineNumber >= renderStartLine && row.lineNumber <= renderEndLine) {
        this.activeByLine.set(row.lineNumber, row);
      } else {
        freeRows.push(row);
      }
    }

    const lines = sameText ? undefined : readVisibleLines(text, renderStartLine, renderEndLine);
    let freeIndex = 0;
    let assignedAny = false;
    for (let lineNumber = renderStartLine; lineNumber <= renderEndLine; lineNumber++) {
      let row = this.activeByLine.get(lineNumber);
      const isNewRow = row === undefined;
      if (!row) {
        row = freeRows[freeIndex++]!;
        this.assignRowToLine(row, lineNumber);
        this.activeByLine.set(lineNumber, row);
        assignedAny = true;
      }
      if (!sameText || isNewRow) {
        const nextText = lines
          ? (lines[lineNumber - renderStartLine] ?? "")
          : text.line(lineNumber).text;
        if (row.lastText !== nextText) {
          row.lastText = nextText;
          row.content.textContent = nextText;
        }
      }
    }

    this.hideFreeRows(freeRows, freeIndex);
    if (assignedAny) {
      this.rowsOutOfOrder = true;
      this.scheduleRowReorder();
    }
  }

  private assignRowToLine(row: PooledRow, lineNumber: number): void {
    if (!row.visible) {
      row.visible = true;
      row.container.style.display = "flex";
    }
    row.lineNumber = lineNumber;
    row.container.style.transform = `translateY(${(lineNumber - 1) * this.lineHeight}px)`;
    row.gutter.textContent = String(lineNumber);
  }

  private hideFreeRows(freeRows: readonly PooledRow[], fromIndex: number): void {
    for (let index = fromIndex; index < freeRows.length; index++) {
      const row = freeRows[index]!;
      if (row.visible) {
        row.lineNumber = -1;
        row.visible = false;
        row.container.style.display = "none";
      }
    }
  }

  private hideAllRows(): void {
    this.hideFreeRows(this.pool, 0);
  }

  private scheduleRowReorder(): void {
    if (this.rowReorderTimer !== undefined) {
      clearTimeout(this.rowReorderTimer);
    }
    this.rowReorderTimer = setTimeout(() => {
      this.rowReorderTimer = undefined;
      this.reorderVisibleRows();
    }, ROW_REORDER_SETTLE_MS);
  }

  private reorderVisibleRows(): void {
    if (!this.rowsOutOfOrder) {
      return;
    }
    this.rowsOutOfOrder = false;
    const { renderStartLine, renderEndLine } = this.lastVisibleRange;
    let nextSibling = this.rowsLayer.firstElementChild;
    for (let lineNumber = renderStartLine; lineNumber <= renderEndLine; lineNumber++) {
      const row = this.activeByLine.get(lineNumber);
      if (!row) {
        continue;
      }
      if (row.container === nextSibling) {
        nextSibling = nextSibling.nextElementSibling;
      } else {
        this.rowsLayer.insertBefore(row.container, nextSibling);
      }
    }
  }

  measureOffsetRect(text: Text, offset: number): DOMRect | undefined {
    return measureTextOffsetRect({
      text,
      offset,
      activeByLine: this.activeByLine,
      lineHeight: this.lineHeight,
    });
  }

  hitTestPointToOffset(text: Text, clientX: number, clientY: number): number {
    return hitTestTextPointToOffset({
      text,
      spacer: this.spacer,
      activeByLine: this.activeByLine,
      lineHeight: this.lineHeight,
      clientX,
      clientY,
    });
  }

  ensureOffsetVisible(text: Text, offset: number, align: RevealAlign = "nearest"): void {
    this.prepareHeight(text);
    const viewHeight = this.host.clientHeight;
    if (viewHeight === 0) {
      this.revealOnceSized = { offset, align };
      return;
    }
    this.revealOnceSized = undefined;
    const clampedOffset = Math.max(0, Math.min(text.length, offset));
    this.pendingHorizontalRevealOffset = clampedOffset;
    const lineInfo = text.lineAt(clampedOffset);
    const lineTop = this.spacer.offsetTop + (lineInfo.number - 1) * this.lineHeight;
    const lineBottom = lineTop + this.lineHeight;
    if (align === "center") {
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
    this.stopCaretBlink();
    if (this.rowReorderTimer !== undefined) {
      clearTimeout(this.rowReorderTimer);
      this.rowReorderTimer = undefined;
    }
    this.caretElement.width = 0;
    this.caretElement.height = 0;
    this.picture.hide();
    this.painter.clear();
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
      styleGutter(gutter);

      const content = document.createElement("span");
      content.className = "irudd-editor-line-text";

      const trailingScrollRoom = document.createElement("span");
      trailingScrollRoom.style.flex = `0 0 ${HORIZONTAL_REVEAL_MARGIN_PX}px`;

      container.appendChild(gutter);
      container.appendChild(content);
      container.appendChild(trailingScrollRoom);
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

  private measureActiveCaret(
    text: Text,
    selection: SelectionRange,
    focused: boolean,
  ): DOMRect | undefined {
    const needsMeasurement =
      (focused || this.pendingHorizontalRevealOffset === selection.head) &&
      this.pictureResolution === undefined;
    if (!needsMeasurement) {
      this.lastCaretRect = undefined;
      return undefined;
    }
    const rect = this.measureOffsetRect(text, selection.head);
    this.lastCaretRect = rect;
    return rect;
  }

  private revealPendingOffsetHorizontally(
    text: Text,
    selectionHead: number,
    measuredCaret: DOMRect | undefined,
  ): boolean {
    const pendingOffset = this.pendingHorizontalRevealOffset;
    if (pendingOffset === undefined || this.pictureResolution !== undefined) {
      return false;
    }
    this.pendingHorizontalRevealOffset = undefined;
    const offset = Math.min(text.length, pendingOffset);
    const lineInfo = text.lineAt(offset);
    if (offset === lineInfo.from && this.host.scrollLeft === 0) {
      return false;
    }
    const row = this.activeByLine.get(lineInfo.number);
    const caretRect =
      offset === selectionHead && measuredCaret !== undefined
        ? measuredCaret
        : this.measureOffsetRect(text, offset);
    if (!row || !caretRect) {
      return false;
    }
    const hostRect = this.host.getBoundingClientRect();
    const scale = scaleFromRect(this.host, hostRect);
    const toContentX = (clientX: number): number =>
      (clientX - hostRect.left) / scale - this.host.clientLeft + this.host.scrollLeft;
    const targetScrollLeft = computeRevealScrollLeft({
      caretX: toContentX(caretRect.left),
      lineTextStartX: toContentX(row.content.getBoundingClientRect().left),
      scrollLeft: this.host.scrollLeft,
      viewportWidth: this.host.clientWidth,
    });
    if (targetScrollLeft !== this.host.scrollLeft) {
      this.host.scrollLeft = targetScrollLeft;
      return true;
    }
    return false;
  }

  private markCurrentLine(
    text: Text,
    selection: SelectionRange,
    focused: boolean,
    spacerOffsetTop: number,
  ): void {
    const isMarked = focused && selection.anchor === selection.head;
    const currentLine = isMarked ? text.lineAt(selection.head).number : undefined;
    const nextMarkedRow =
      currentLine === undefined ? undefined : this.activeByLine.get(currentLine);
    if (this.lastMarkedRow !== nextMarkedRow) {
      this.lastMarkedRow?.container.removeAttribute(CURRENT_LINE_ATTRIBUTE);
      nextMarkedRow?.container.setAttribute(CURRENT_LINE_ATTRIBUTE, "");
      this.lastMarkedRow = nextMarkedRow;
    }
    if (this.lastHostMarked !== isMarked) {
      this.host.toggleAttribute(CURRENT_LINE_ATTRIBUTE, isMarked);
      this.lastHostMarked = isMarked;
    }
    if (currentLine !== undefined) {
      const top = spacerOffsetTop + (currentLine - 1) * this.lineHeight;
      if (top !== this.lastCurrentLineTop) {
        this.host.style.setProperty("--irudd-current-line-top", `${top}px`);
        this.lastCurrentLineTop = top;
      }
      if (this.lineHeight !== this.lastCurrentLineHeight) {
        this.host.style.setProperty("--irudd-line-height", `${this.lineHeight}px`);
        this.lastCurrentLineHeight = this.lineHeight;
      }
    }
  }

  private updateCaret(
    text: Text,
    selection: SelectionRange,
    focused: boolean,
    measuredCaret: DOMRect | undefined,
    keepBlink: boolean,
  ): void {
    if (!focused || !measuredCaret) {
      if (this.caretShown) {
        this.caretShown = false;
        this.caretElement.style.display = "none";
      }
      this.stopCaretBlink();
      return;
    }
    const spacerRect = this.spacer.getBoundingClientRect();
    const scale = scaleFromRect(this.spacer, spacerRect);
    const x = (measuredCaret.left - spacerRect.left) / scale;
    const y = (text.lineAt(selection.head).number - 1) * this.lineHeight;
    const place = `translate(${x}px, ${y}px)`;
    const hasMoved = this.caretElement.style.transform !== place;
    const becameShown = !this.caretShown;
    if (becameShown) {
      this.caretShown = true;
      this.caretElement.style.display = "block";
    }
    if (hasMoved) {
      this.caretElement.style.transform = place;
    }
    const needsRedraw = this.syncCaretSurface(becameShown);
    if (hasMoved || becameShown || !keepBlink) {
      this.resetCaretBlink();
    } else if (needsRedraw) {
      this.drawCaret(this.caretBlinkVisible);
    }
  }

  private syncCaretSurface(refreshColor: boolean): boolean {
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const width = Math.max(1, Math.round(CARET_WIDTH_PX * dpr));
    const height = Math.max(1, Math.round(this.lineHeight * dpr));
    const radius = CARET_RADIUS_PX * dpr;
    let needsRedraw = false;
    if (width !== this.caretBackingWidth || height !== this.caretBackingHeight) {
      this.caretElement.width = width;
      this.caretElement.height = height;
      this.caretBackingWidth = width;
      this.caretBackingHeight = height;
      this.caretRadiusBackingPx = radius;
      this.caretPaintedVisible = false;
      needsRedraw = true;
    }
    if (
      (refreshColor || needsRedraw) &&
      typeof window !== "undefined" &&
      typeof window.getComputedStyle === "function"
    ) {
      const computed = window.getComputedStyle(this.caretElement).color;
      if (computed && computed !== this.caretColor) {
        this.caretColor = computed;
        this.caretPaintedVisible = false;
        needsRedraw = true;
      }
    }
    return needsRedraw;
  }

  private drawCaret(visible: boolean): void {
    if (this.caretPaintedVisible === visible) {
      return;
    }
    this.caretPaintedVisible = visible;
    const context = this.caretContext;
    if (!context) {
      this.caretElement.style.opacity = visible ? "1" : "0";
      return;
    }
    const width = this.caretBackingWidth;
    const height = this.caretBackingHeight;
    context.clearRect(0, 0, width, height);
    if (!visible || width === 0 || height === 0) {
      return;
    }
    context.fillStyle = this.caretColor;
    if (typeof context.roundRect === "function") {
      context.beginPath();
      context.roundRect(0, 0, width, height, this.caretRadiusBackingPx);
      context.fill();
    } else {
      context.fillRect(0, 0, width, height);
    }
  }

  private resetCaretBlink(): void {
    this.stopCaretBlink();
    this.caretBlinkVisible = true;
    this.drawCaret(true);
    if (prefersReducedMotion()) {
      return;
    }
    this.caretBlinkTimer = setInterval(() => {
      this.caretBlinkVisible = !this.caretBlinkVisible;
      this.drawCaret(this.caretBlinkVisible);
    }, CARET_BLINK_INTERVAL_MS);
  }

  private stopCaretBlink(): void {
    if (this.caretBlinkTimer !== undefined) {
      clearInterval(this.caretBlinkTimer);
      this.caretBlinkTimer = undefined;
    }
  }
}
