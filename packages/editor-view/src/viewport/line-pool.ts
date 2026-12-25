import type { SelectionRange, Text } from "@irudd-text/core";
import type { SyntaxLines } from "../syntax/line-states.ts";
import type { Token } from "../syntax/tokens.ts";
import { FarPicture } from "./far-picture.ts";
import { gutterColumnsFor, setGutterColumns, styleGutter } from "./gutter.ts";
import { HighlightPainter, type FoundText } from "./highlights.ts";
import { HORIZONTAL_REVEAL_MARGIN_PX, computeRevealScrollLeft } from "./horizontal-reveal.ts";
import { hitTestTextPointToOffset, measureTextOffsetRect } from "./text-geometry.ts";
import { computeVisibleLineRange, type VisibleLineRange } from "./visible-range.ts";

const CURRENT_LINE_ATTRIBUTE = "data-current-line";
const CARET_BLINK_INTERVAL_MS = 550;
const ROW_REORDER_SETTLE_MS = 150;
const ONLY_PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const SCALE_EPSILON = 0.001;
const MONOSPACE_WIDTH_TOLERANCE_PX = 0.05;
const MAX_POOLED_TOKEN_SPANS = 512;
const MAX_SHARED_POOLED_ROWS = 64;
const TOKEN_CLASS_PREFIX = "irudd-tok-";

const sharedRowPools = new WeakMap<Document, PooledRow[]>();
const sharedSpanPools = new WeakMap<Document, HTMLSpanElement[]>();

function getSharedRowPool(doc: Document): PooledRow[] {
  let pool = sharedRowPools.get(doc);
  if (!pool) {
    pool = [];
    sharedRowPools.set(doc, pool);
  }
  return pool;
}

function getSharedSpanPool(doc: Document): HTMLSpanElement[] {
  let pool = sharedSpanPools.get(doc);
  if (!pool) {
    pool = [];
    sharedSpanPools.set(doc, pool);
  }
  return pool;
}

interface PooledRow {
  readonly container: HTMLDivElement;
  readonly gutter: HTMLSpanElement;
  readonly content: HTMLSpanElement;
  lineNumber: number;
  lastText: string;
  lastTokens: readonly Token[] | undefined;
  visible: boolean;
}

interface CachedGeometry {
  readonly hostRect: DOMRect;
  readonly hostClientWidth: number;
  readonly hostClientHeight: number;
  readonly hostClientLeft: number;
  readonly hostClientTop: number;
  readonly spacerOffsetTop: number;
  readonly gutterWidthPx: number;
  readonly charWidthPx: number;
  readonly scale: number;
}

interface MeasuredCaret {
  readonly rect: DOMRect;
  readonly xInSpacer: number | undefined;
}

function recycleRemovedNode(node: ChildNode, spanPool: HTMLSpanElement[]): void {
  if (
    node.nodeType === Node.ELEMENT_NODE &&
    (node as Element).tagName === "SPAN" &&
    spanPool.length < MAX_POOLED_TOKEN_SPANS
  ) {
    spanPool.push(node as HTMLSpanElement);
  }
}

function setPlainRowText(
  content: HTMLSpanElement,
  text: string,
  spanPool: HTMLSpanElement[],
): void {
  const first = content.firstChild;
  if (first && first === content.lastChild && first.nodeType === Node.TEXT_NODE) {
    if ((first as globalThis.Text).data !== text) {
      (first as globalThis.Text).data = text;
    }
    return;
  }
  while (content.firstChild) {
    const removed = content.firstChild;
    content.removeChild(removed);
    recycleRemovedNode(removed, spanPool);
  }
  if (text.length > 0) {
    content.appendChild(document.createTextNode(text));
  }
}

function setTokenizedRowContent(
  content: HTMLSpanElement,
  text: string,
  tokens: readonly Token[] | undefined,
  spanPool: HTMLSpanElement[],
): void {
  if (!tokens || tokens.length === 0 || text.length === 0) {
    setPlainRowText(content, text, spanPool);
    return;
  }

  let cursor: ChildNode | null = content.firstChild;
  const placeText = (segment: string): void => {
    if (cursor && cursor.nodeType === Node.TEXT_NODE) {
      const existing = cursor as globalThis.Text;
      if (existing.data !== segment) {
        existing.data = segment;
      }
      cursor = cursor.nextSibling;
      return;
    }
    const created = document.createTextNode(segment);
    if (cursor) {
      content.insertBefore(created, cursor);
    } else {
      content.appendChild(created);
    }
  };

  const placeSpan = (className: string, segment: string): void => {
    if (cursor && cursor.nodeType === Node.ELEMENT_NODE) {
      const existing = cursor as HTMLSpanElement;
      if (existing.className !== className) {
        existing.className = className;
      }
      const child = existing.firstChild;
      if (child && child === existing.lastChild && child.nodeType === Node.TEXT_NODE) {
        if ((child as globalThis.Text).data !== segment) {
          (child as globalThis.Text).data = segment;
        }
      } else {
        existing.textContent = segment;
      }
      cursor = cursor.nextSibling;
      return;
    }
    const span = spanPool.pop() ?? document.createElement("span");
    span.className = className;
    const child = span.firstChild;
    if (child && child === span.lastChild && child.nodeType === Node.TEXT_NODE) {
      (child as globalThis.Text).data = segment;
    } else {
      span.textContent = segment;
    }
    if (cursor) {
      content.insertBefore(span, cursor);
    } else {
      content.appendChild(span);
    }
  };

  let at = 0;
  for (const token of tokens) {
    const start = Math.max(at, Math.min(text.length, token.from));
    const end = Math.max(start, Math.min(text.length, token.to));
    if (start > at) {
      placeText(text.slice(at, start));
    }
    if (end > start) {
      placeSpan(`${TOKEN_CLASS_PREFIX}${token.kind}`, text.slice(start, end));
    }
    at = end;
  }
  if (at < text.length) {
    placeText(text.slice(at));
  }

  while (cursor) {
    const next = cursor.nextSibling;
    content.removeChild(cursor);
    recycleRemovedNode(cursor, spanPool);
    cursor = next;
  }
}

function measureAsciiAdvancePx(row: PooledRow, scale: number): number | undefined {
  for (let child = row.content.firstChild; child !== null; child = child.nextSibling) {
    const textNode =
      child.nodeType === Node.TEXT_NODE
        ? (child as globalThis.Text)
        : child.firstChild?.nodeType === Node.TEXT_NODE
          ? (child.firstChild as globalThis.Text)
          : undefined;
    if (!textNode) {
      continue;
    }
    const text = textNode.data;
    let runLength = 0;
    while (runLength < text.length && runLength < 64) {
      const code = text.charCodeAt(runLength);
      if (code < 0x20 || code > 0x7e) {
        break;
      }
      runLength++;
    }
    if (runLength < 2) {
      continue;
    }
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, runLength);
    const fullWidth = range.getBoundingClientRect().width;
    if (fullWidth <= 0) {
      continue;
    }
    const averagePx = fullWidth / (runLength * scale);
    range.setStart(textNode, 0);
    range.setEnd(textNode, 1);
    const firstWidthPx = range.getBoundingClientRect().width / scale;
    if (Math.abs(firstWidthPx - averagePx) > MONOSPACE_WIDTH_TOLERANCE_PX) {
      return undefined;
    }
    return averagePx;
  }
  return undefined;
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
  private readonly caretElement: HTMLDivElement;
  private readonly painter = new HighlightPainter();
  private readonly picture: FarPicture;
  private pictureResolution: number | undefined;
  private lineHeight: number;
  private readonly pool: PooledRow[] = [];
  private readonly spanPool: HTMLSpanElement[];
  private readonly sharedRowPool: PooledRow[];
  private readonly activeByLine = new Map<number, PooledRow>();
  private lastRenderedText: Text | undefined;
  private lastRenderedSyntax: SyntaxLines | undefined;
  private lastTotalHeight = 0;
  private lastGutterColumns = 0;
  private lastMarkedRow: PooledRow | undefined;
  private lastHostMarked = false;
  private lastCaretRect: DOMRect | undefined;
  private geometry: CachedGeometry | undefined;
  private destroyed = false;
  private caretBlinkTimer: ReturnType<typeof setInterval> | undefined;
  private caretBlinkHoldUntil = 0;
  private caretBlinkVisible = true;
  private caretShown = false;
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
    this.spanPool = getSharedSpanPool(host.ownerDocument);
    this.sharedRowPool = getSharedRowPool(host.ownerDocument);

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

    this.caretElement = document.createElement("div");
    this.caretElement.className = "irudd-editor-caret";
    this.caretElement.style.position = "absolute";
    this.caretElement.style.width = "2px";
    this.caretElement.style.height = `${lineHeight}px`;
    this.caretElement.style.pointerEvents = "none";
    this.caretElement.style.display = "none";

    this.spacer.appendChild(this.rowsLayer);
    this.picture = new FarPicture(host, this.spacer);
    this.spacer.appendChild(this.caretElement);
    this.host.appendChild(this.spacer);
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!this.destroyed) {
          this.invalidateGeometry();
        }
      });
    }
  }

  invalidateGeometry(): void {
    this.geometry = undefined;
  }

  get cachedControlBounds(): DOMRect | undefined {
    return this.geometry?.hostRect;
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
    this.invalidateGeometry();
    for (const row of this.pool) {
      row.lineNumber = -1;
      row.container.style.height = `${lineHeight}px`;
      row.container.style.lineHeight = `${lineHeight}px`;
    }
  }

  setPictured(resolution: number | undefined): void {
    this.pictureResolution = resolution;
    this.invalidateGeometry();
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
      this.invalidateGeometry();
    }

    if (this.revealOnceSized) {
      this.ensureOffsetVisible(text, this.revealOnceSized.offset, this.revealOnceSized.align);
    }
    const currentScrollTop = this.host.scrollTop;
    let currentScrollLeft = this.host.scrollLeft;
    if (scrollLeft !== undefined && currentScrollLeft !== scrollLeft) {
      this.host.scrollLeft = scrollLeft;
      currentScrollLeft = scrollLeft;
    }
    const spacerOffsetTop = this.geometry?.spacerOffsetTop ?? this.spacer.offsetTop;
    const viewportHeight =
      this.geometry?.hostClientHeight || this.host.clientHeight || this.lineHeight * 30;
    const effectiveScrollTop = Math.max(0, currentScrollTop - spacerOffsetTop);
    const range = computeVisibleLineRange({
      scrollTop: effectiveScrollTop,
      viewportHeight,
      lineHeight: this.lineHeight,
      totalLines: text.lines,
    });
    this.lastVisibleRange = range;

    if (this.pictureResolution === undefined) {
      this.picture.hide();
      this.renderRows(text, range, syntax);
    } else {
      this.activeByLine.clear();
      this.hideAllRows();
      this.lastRenderedText = undefined;
      this.lastRenderedSyntax = undefined;
      const { lineHeight, pictureResolution: resolution } = this;
      this.picture.show({ text, range, syntax, lineHeight, resolution });
    }

    this.painter.paint({
      text,
      activeByLine: this.activeByLine,
      visibleRange: this.lastVisibleRange,
      selection,
      compositionRange,
      found,
    });
    this.markCurrentLine(text, selection, focused);
    if (this.geometry === undefined && this.pictureResolution === undefined) {
      this.calibrateGeometry();
    }
    let measuredCaret = this.measureActiveCaret(
      text,
      selection,
      focused,
      currentScrollTop,
      currentScrollLeft,
    );
    const nextScrollLeft = this.revealPendingOffsetHorizontally(
      text,
      selection.head,
      measuredCaret,
      currentScrollLeft,
    );
    if (nextScrollLeft !== undefined) {
      measuredCaret = this.remeasureCaretAfterHorizontalScroll(
        text,
        selection,
        focused,
        measuredCaret,
        currentScrollTop,
        currentScrollLeft,
        nextScrollLeft,
      );
    }
    this.updateCaret(text, selection, focused, measuredCaret, keepBlink ?? false);
    return range;
  }

  private remeasureCaretAfterHorizontalScroll(
    text: Text,
    selection: SelectionRange,
    focused: boolean,
    measuredCaret: MeasuredCaret | undefined,
    scrollTop: number,
    previousScrollLeft: number,
    nextScrollLeft: number,
  ): MeasuredCaret | undefined {
    if (measuredCaret?.xInSpacer !== undefined) {
      const delta = nextScrollLeft - previousScrollLeft;
      const shifted: MeasuredCaret = {
        xInSpacer: measuredCaret.xInSpacer,
        rect: new DOMRect(
          measuredCaret.rect.x - delta,
          measuredCaret.rect.y,
          measuredCaret.rect.width,
          measuredCaret.rect.height,
        ),
      };
      this.lastCaretRect = shifted.rect;
      return shifted;
    }
    return this.measureActiveCaret(text, selection, focused, scrollTop, nextScrollLeft);
  }

  private renderRows(text: Text, range: VisibleLineRange, syntax: SyntaxLines | undefined): void {
    const { renderStartLine, renderEndLine } = range;
    this.ensurePoolSize(renderEndLine - renderStartLine + 1);

    const textUnchanged = text === this.lastRenderedText;
    const contentMayChange = !textUnchanged || syntax !== this.lastRenderedSyntax;
    this.lastRenderedText = text;
    this.lastRenderedSyntax = syntax;

    const freeRows = this.partitionPooledRows(renderStartLine, renderEndLine);
    const lines = textUnchanged
      ? undefined
      : readVisibleLines(text, renderStartLine, renderEndLine);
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
      if (contentMayChange || isNewRow) {
        this.syncRowContent(
          row,
          text,
          lineNumber,
          lines ? lines[lineNumber - renderStartLine] : undefined,
          syntax,
        );
      }
    }

    this.hideFreeRows(freeRows, freeIndex);
    if (assignedAny) {
      this.rowsOutOfOrder = true;
      this.scheduleRowReorder();
    }
  }

  private partitionPooledRows(renderStartLine: number, renderEndLine: number): PooledRow[] {
    const freeRows: PooledRow[] = [];
    this.activeByLine.clear();
    for (const row of this.pool) {
      if (row.visible && row.lineNumber >= renderStartLine && row.lineNumber <= renderEndLine) {
        this.activeByLine.set(row.lineNumber, row);
      } else {
        freeRows.push(row);
      }
    }
    return freeRows;
  }

  private syncRowContent(
    row: PooledRow,
    text: Text,
    lineNumber: number,
    preSlicedLine: string | undefined,
    syntax: SyntaxLines | undefined,
  ): void {
    const nextText = preSlicedLine ?? text.line(lineNumber).text;
    const nextTokens = syntax?.tokensOfLine(text, lineNumber);
    if (row.lastText === nextText && row.lastTokens === nextTokens) {
      return;
    }
    row.lastText = nextText;
    row.lastTokens = nextTokens;
    setTokenizedRowContent(row.content, nextText, nextTokens, this.spanPool);
  }

  private assignRowToLine(row: PooledRow, lineNumber: number): void {
    if (!row.visible) {
      row.visible = true;
      row.container.style.display = "flex";
    }
    row.lineNumber = lineNumber;
    row.container.style.transform = `translateY(${(lineNumber - 1) * this.lineHeight}px)`;
    const text = String(lineNumber);
    const first = row.gutter.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      (first as globalThis.Text).data = text;
    } else {
      row.gutter.textContent = text;
    }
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
    const viewHeight = this.geometry?.hostClientHeight ?? this.host.clientHeight;
    if (viewHeight === 0) {
      this.revealOnceSized = { offset, align };
      return;
    }
    this.revealOnceSized = undefined;
    const clampedOffset = Math.max(0, Math.min(text.length, offset));
    this.pendingHorizontalRevealOffset = clampedOffset;
    const lineInfo = text.lineAt(clampedOffset);
    const spacerOffsetTop = this.geometry?.spacerOffsetTop ?? this.spacer.offsetTop;
    const lineTop = spacerOffsetTop + (lineInfo.number - 1) * this.lineHeight;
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
    this.destroyed = true;
    this.stopCaretBlink();
    if (this.rowReorderTimer !== undefined) {
      clearTimeout(this.rowReorderTimer);
      this.rowReorderTimer = undefined;
    }
    this.picture.hide();
    this.painter.clear();
    for (const row of this.pool) {
      row.container.remove();
      if (this.sharedRowPool.length < MAX_SHARED_POOLED_ROWS) {
        row.container.removeAttribute(CURRENT_LINE_ATTRIBUTE);
        row.container.style.display = "none";
        row.lineNumber = -1;
        row.visible = false;
        row.lastText = "";
        row.lastTokens = undefined;
        setPlainRowText(row.content, "", this.spanPool);
        this.sharedRowPool.push(row);
      }
    }
    this.pool.length = 0;
    this.activeByLine.clear();
    this.spacer.remove();
  }

  private ensurePoolSize(needed: number): void {
    while (this.pool.length < needed) {
      const reused = this.sharedRowPool.pop();
      if (reused) {
        reused.container.style.height = `${this.lineHeight}px`;
        reused.container.style.lineHeight = `${this.lineHeight}px`;
        this.rowsLayer.appendChild(reused.container);
        this.pool.push(reused);
        continue;
      }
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
      container.style.contain = "style";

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
        lastTokens: undefined,
        visible: false,
      });
    }
  }

  private calibrateGeometry(): void {
    const hostClientWidth = this.host.clientWidth;
    const hostClientHeight = this.host.clientHeight;
    if (hostClientWidth <= 0 || hostClientHeight <= 0) {
      return;
    }
    const hostRect = this.host.getBoundingClientRect();
    const scale = scaleFromRect(this.host, hostRect);
    if (Math.abs(scale - 1) > SCALE_EPSILON) {
      return;
    }
    const spacerRect = this.spacer.getBoundingClientRect();
    const firstRow = this.activeByLine.values().next().value;
    if (!firstRow) {
      return;
    }
    const contentLeft = firstRow.content.getBoundingClientRect().left;
    const gutterWidthPx = (contentLeft - spacerRect.left) / scale;
    let charWidthPx: number | undefined;
    for (const row of this.activeByLine.values()) {
      charWidthPx = measureAsciiAdvancePx(row, scale);
      if (charWidthPx !== undefined) {
        break;
      }
    }
    if (charWidthPx === undefined || gutterWidthPx <= 0) {
      return;
    }
    this.geometry = {
      hostRect,
      hostClientWidth,
      hostClientHeight,
      hostClientLeft: this.host.clientLeft,
      hostClientTop: this.host.clientTop,
      spacerOffsetTop: this.spacer.offsetTop,
      gutterWidthPx,
      charWidthPx,
      scale,
    };
  }

  private measureFastCaret(
    text: Text,
    offset: number,
    scrollTop: number,
    scrollLeft: number,
  ): MeasuredCaret | undefined {
    const geometry = this.geometry;
    if (!geometry) {
      return undefined;
    }
    const clamped = Math.max(0, Math.min(text.length, offset));
    const lineInfo = text.lineAt(clamped);
    if (!this.activeByLine.has(lineInfo.number)) {
      return undefined;
    }
    const column = clamped - lineInfo.from;
    const prefix = column === 0 ? "" : lineInfo.text.slice(0, column);
    if (!ONLY_PRINTABLE_ASCII.test(prefix)) {
      return undefined;
    }
    let charWidth = 0;
    if (column < lineInfo.text.length) {
      const nextCode = lineInfo.text.charCodeAt(column);
      if (nextCode < 0x20 || nextCode > 0x7e) {
        return undefined;
      }
      charWidth = geometry.charWidthPx;
    }
    const xInSpacer = geometry.gutterWidthPx + column * geometry.charWidthPx;
    const yInSpacer = (lineInfo.number - 1) * this.lineHeight;
    const clientLeft = geometry.hostRect.left + geometry.hostClientLeft - scrollLeft + xInSpacer;
    const clientTop =
      geometry.hostRect.top +
      geometry.hostClientTop -
      scrollTop +
      geometry.spacerOffsetTop +
      yInSpacer;
    return {
      xInSpacer,
      rect: new DOMRect(clientLeft, clientTop, charWidth, this.lineHeight),
    };
  }

  private measureActiveCaret(
    text: Text,
    selection: SelectionRange,
    focused: boolean,
    scrollTop: number,
    scrollLeft: number,
  ): MeasuredCaret | undefined {
    const needsMeasurement =
      (focused || this.pendingHorizontalRevealOffset === selection.head) &&
      this.pictureResolution === undefined;
    if (!needsMeasurement) {
      this.lastCaretRect = undefined;
      return undefined;
    }
    const fast = this.measureFastCaret(text, selection.head, scrollTop, scrollLeft);
    if (fast) {
      this.lastCaretRect = fast.rect;
      return fast;
    }
    const rect = this.measureOffsetRect(text, selection.head);
    this.lastCaretRect = rect;
    return rect ? { rect, xInSpacer: undefined } : undefined;
  }

  private revealPendingOffsetHorizontally(
    text: Text,
    selectionHead: number,
    measuredCaret: MeasuredCaret | undefined,
    scrollLeft: number,
  ): number | undefined {
    const pendingOffset = this.pendingHorizontalRevealOffset;
    if (pendingOffset === undefined || this.pictureResolution !== undefined) {
      return undefined;
    }
    this.pendingHorizontalRevealOffset = undefined;
    const offset = Math.min(text.length, pendingOffset);
    const lineInfo = text.lineAt(offset);
    if (offset === lineInfo.from && scrollLeft === 0) {
      return undefined;
    }
    const geometry = this.geometry;
    if (offset === selectionHead && measuredCaret?.xInSpacer !== undefined && geometry) {
      const targetScrollLeft = computeRevealScrollLeft({
        caretX: measuredCaret.xInSpacer,
        lineTextStartX: geometry.gutterWidthPx,
        scrollLeft,
        viewportWidth: geometry.hostClientWidth,
      });
      if (targetScrollLeft !== scrollLeft) {
        this.host.scrollLeft = targetScrollLeft;
        return targetScrollLeft;
      }
      return undefined;
    }
    const row = this.activeByLine.get(lineInfo.number);
    const caretRect =
      offset === selectionHead && measuredCaret !== undefined
        ? measuredCaret.rect
        : this.measureOffsetRect(text, offset);
    if (!row || !caretRect) {
      return undefined;
    }
    const hostRect = this.host.getBoundingClientRect();
    const scale = scaleFromRect(this.host, hostRect);
    const toContentX = (clientX: number): number =>
      (clientX - hostRect.left) / scale - this.host.clientLeft + scrollLeft;
    const targetScrollLeft = computeRevealScrollLeft({
      caretX: toContentX(caretRect.left),
      lineTextStartX: toContentX(row.content.getBoundingClientRect().left),
      scrollLeft,
      viewportWidth: this.host.clientWidth,
    });
    if (targetScrollLeft !== scrollLeft) {
      this.host.scrollLeft = targetScrollLeft;
      return targetScrollLeft;
    }
    return undefined;
  }

  private markCurrentLine(text: Text, selection: SelectionRange, focused: boolean): void {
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
  }

  private updateCaret(
    text: Text,
    selection: SelectionRange,
    focused: boolean,
    measuredCaret: MeasuredCaret | undefined,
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
    let x: number;
    if (measuredCaret.xInSpacer !== undefined) {
      x = measuredCaret.xInSpacer;
    } else {
      const spacerRect = this.spacer.getBoundingClientRect();
      const scale = scaleFromRect(this.spacer, spacerRect);
      x = (measuredCaret.rect.left - spacerRect.left) / scale;
    }
    const y = (text.lineAt(selection.head).number - 1) * this.lineHeight;
    const place = `translate3d(${x}px, ${y}px, 0)`;
    const hasMoved = this.caretElement.style.transform !== place;
    const becameShown = !this.caretShown;
    if (becameShown) {
      this.caretShown = true;
      this.caretElement.style.display = "block";
    }
    if (hasMoved) {
      this.caretElement.style.transform = place;
    }
    if (hasMoved || becameShown || !keepBlink) {
      this.resetCaretBlink();
    }
  }

  private resetCaretBlink(): void {
    if (!this.caretBlinkVisible) {
      this.caretBlinkVisible = true;
      this.caretElement.style.opacity = "1";
    }
    if (prefersReducedMotion()) {
      this.stopCaretBlink();
      return;
    }
    this.caretBlinkHoldUntil = performance.now() + CARET_BLINK_INTERVAL_MS;
    if (this.caretBlinkTimer === undefined) {
      this.caretBlinkTimer = setInterval(() => {
        if (this.destroyed || !this.caretShown) {
          this.stopCaretBlink();
          return;
        }
        if (performance.now() < this.caretBlinkHoldUntil) {
          return;
        }
        this.caretBlinkVisible = !this.caretBlinkVisible;
        this.caretElement.style.opacity = this.caretBlinkVisible ? "1" : "0";
      }, CARET_BLINK_INTERVAL_MS);
    }
  }

  private stopCaretBlink(): void {
    if (this.caretBlinkTimer !== undefined) {
      clearInterval(this.caretBlinkTimer);
      this.caretBlinkTimer = undefined;
    }
  }
}
