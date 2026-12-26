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
const CARET_WIDTH_PX = 2;
const CARET_RADIUS_PX = 1;
const DEFAULT_CARET_COLOR = "#000000";
const CARET_BLINK_INTERVAL_MS = 550;
const ROW_REORDER_SETTLE_MS = 150;
const ONLY_PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const SCALE_EPSILON = 0.001;
const MONOSPACE_WIDTH_TOLERANCE_PX = 0.05;
const MONOSPACE_PROBE_COUNT = 32;
const MONOSPACE_WIDE_PROBE = "W".repeat(MONOSPACE_PROBE_COUNT);
const MONOSPACE_NARROW_PROBE = "i".repeat(MONOSPACE_PROBE_COUNT);
const MAX_POOLED_TOKEN_SPANS = 512;
const MAX_SHARED_POOLED_ROWS = 64;
const TOKEN_CLASS_PREFIX = "irudd-tok-";

const sharedRowPools = new WeakMap<Document, PooledRow[]>();
const sharedSpanPools = new WeakMap<Document, HTMLSpanElement[]>();
const cachedMonospaceAdvances = new WeakMap<Document, Map<string, number | undefined>>();
const observedMonospaceFontDocs = new WeakSet<Document>();

function watchMonospaceFonts(doc: Document): void {
  if (observedMonospaceFontDocs.has(doc) || !doc.fonts) {
    return;
  }
  observedMonospaceFontDocs.add(doc);
  doc.fonts.addEventListener?.("loadingdone", () => {
    cachedMonospaceAdvances.get(doc)?.clear();
  });
}

function isMonospaceFontLoaded(doc: Document, font: string): boolean {
  if (!doc.fonts || typeof doc.fonts.check !== "function") {
    return true;
  }
  try {
    return doc.fonts.check(font);
  } catch {
    return true;
  }
}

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
  readonly xInSpacer: number | undefined;
  readonly yInSpacer: number;
  readonly charWidth: number;
  readonly rect: DOMRect | undefined;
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
    content.appendChild(content.ownerDocument.createTextNode(text));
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

  const doc = content.ownerDocument;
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
    const created = doc.createTextNode(segment);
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
    const span = spanPool.pop() ?? doc.createElement("span");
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

function measureMonospaceAdvancePx(rowsLayer: HTMLElement, scale: number): number | undefined {
  const doc = rowsLayer.ownerDocument;
  watchMonospaceFonts(doc);
  const style = getComputedStyle(rowsLayer);
  const font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  let byFont = cachedMonospaceAdvances.get(doc);
  if (byFont?.has(font)) {
    return byFont.get(font);
  }
  const wrapper = doc.createElement("div");
  wrapper.style.position = "absolute";
  wrapper.style.top = "0";
  wrapper.style.left = "0";
  wrapper.style.visibility = "hidden";
  wrapper.style.whiteSpace = "pre";
  wrapper.style.pointerEvents = "none";
  const wideProbe = doc.createElement("span");
  wideProbe.textContent = MONOSPACE_WIDE_PROBE;
  const narrowProbe = doc.createElement("span");
  narrowProbe.textContent = MONOSPACE_NARROW_PROBE;
  wrapper.append(wideProbe, narrowProbe);
  rowsLayer.appendChild(wrapper);
  const wideWidth = wideProbe.getBoundingClientRect().width;
  const narrowWidth = narrowProbe.getBoundingClientRect().width;
  wrapper.remove();
  if (wideWidth <= 0) {
    return undefined;
  }
  const wideAdvance = wideWidth / (MONOSPACE_PROBE_COUNT * scale);
  const narrowAdvance = narrowWidth / (MONOSPACE_PROBE_COUNT * scale);
  const advance =
    Math.abs(wideAdvance - narrowAdvance) > MONOSPACE_WIDTH_TOLERANCE_PX ? undefined : wideAdvance;
  if (isMonospaceFontLoaded(doc, font)) {
    if (!byFont) {
      byFont = new Map();
      cachedMonospaceAdvances.set(doc, byFont);
    }
    byFont.set(font, advance);
  }
  return advance;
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
  private readonly spanPool: HTMLSpanElement[];
  private readonly sharedRowPool: PooledRow[];
  private readonly activeByLine = new Map<number, PooledRow>();
  private lastRenderedText: Text | undefined;
  private lastRenderedSyntax: SyntaxLines | undefined;
  private lastTotalHeight = 0;
  private lastGutterColumns = 0;
  private lastMarkedRow: PooledRow | undefined;
  private geometry: CachedGeometry | undefined;
  private destroyed = false;
  private readonly cleanupFonts: (() => void) | undefined;
  private caretBlinkTimer: ReturnType<typeof setInterval> | undefined;
  private caretBlinkHoldUntil = 0;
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
    const doc = host.ownerDocument;
    this.spanPool = getSharedSpanPool(doc);
    this.sharedRowPool = getSharedRowPool(doc);

    this.spacer = doc.createElement("div");
    this.spacer.className = "irudd-editor-spacer";
    this.spacer.style.position = "relative";
    this.spacer.style.minWidth = "100%";

    this.rowsLayer = doc.createElement("div");
    this.rowsLayer.className = "irudd-editor-rows";
    this.rowsLayer.style.position = "absolute";
    this.rowsLayer.style.top = "0";
    this.rowsLayer.style.left = "0";
    this.rowsLayer.style.right = "0";
    this.rowsLayer.style.minHeight = "100%";

    this.caretElement = doc.createElement("canvas");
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
    const fonts = doc.fonts;
    if (fonts) {
      const onFontsLoaded = (): void => {
        if (!this.destroyed) {
          this.invalidateGeometry();
        }
      };
      if (fonts.ready) {
        void fonts.ready.then(onFontsLoaded);
      }
      if (typeof fonts.addEventListener === "function") {
        fonts.addEventListener("loadingdone", onFontsLoaded);
        this.cleanupFonts = () => {
          fonts.removeEventListener("loadingdone", onFontsLoaded);
        };
      }
    }
  }

  invalidateGeometry(): void {
    this.geometry = undefined;
  }

  get textElement(): HTMLElement {
    return this.rowsLayer;
  }

  get contentElement(): HTMLElement {
    return this.spacer;
  }

  measureCaretClientRect(text: Text, offset: number, controlBounds: DOMRect): DOMRect | undefined {
    const geometry = this.geometry;
    const scale = scaleFromRect(this.host, controlBounds);
    if (geometry && Math.abs(scale - 1) <= SCALE_EPSILON) {
      const fast = this.measureFastCaret(text, offset);
      if (fast?.xInSpacer !== undefined) {
        const clientLeft =
          controlBounds.left + geometry.hostClientLeft - this.host.scrollLeft + fast.xInSpacer;
        const clientTop =
          controlBounds.top +
          geometry.hostClientTop -
          this.host.scrollTop +
          geometry.spacerOffsetTop +
          fast.yInSpacer;
        return new DOMRect(clientLeft, clientTop, fast.charWidth, this.lineHeight);
      }
    }
    return this.measureOffsetRect(text, offset);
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

  private resolveScrollLeft(scrollLeft: number | undefined): number {
    const currentScrollLeft = this.host.scrollLeft;
    if (scrollLeft !== undefined && currentScrollLeft !== scrollLeft) {
      this.host.scrollLeft = scrollLeft;
      return scrollLeft;
    }
    return currentScrollLeft;
  }

  private renderContent(
    text: Text,
    range: VisibleLineRange,
    syntax: SyntaxLines | undefined,
    scrollLeft: number | undefined,
  ): number {
    if (this.pictureResolution === undefined) {
      this.picture.hide();
      this.renderRows(text, range, syntax);
      return this.resolveScrollLeft(scrollLeft);
    }
    const currentScrollLeft = this.resolveScrollLeft(scrollLeft);
    this.activeByLine.clear();
    this.hideAllRows();
    this.lastRenderedText = undefined;
    this.lastRenderedSyntax = undefined;
    this.picture.show({
      text,
      range,
      syntax,
      lineHeight: this.lineHeight,
      resolution: this.pictureResolution,
    });
    return currentScrollLeft;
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

    const currentScrollLeft = this.renderContent(text, range, syntax, scrollLeft);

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
    let measuredCaret = this.measureActiveCaret(text, selection, focused);
    const nextScrollLeft = this.revealPendingOffsetHorizontally(
      text,
      selection.head,
      measuredCaret,
      currentScrollLeft,
    );
    if (nextScrollLeft !== undefined && measuredCaret?.xInSpacer === undefined) {
      measuredCaret = this.measureActiveCaret(text, selection, focused);
    }
    this.updateCaret(text, selection, focused, measuredCaret, keepBlink ?? false);
    return range;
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
    this.cleanupFonts?.();
    this.stopCaretBlink();
    if (this.rowReorderTimer !== undefined) {
      clearTimeout(this.rowReorderTimer);
      this.rowReorderTimer = undefined;
    }
    this.caretElement.width = 0;
    this.caretElement.height = 0;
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
      const doc = this.host.ownerDocument;
      const container = doc.createElement("div");
      container.className = "irudd-editor-row";
      container.style.position = "absolute";
      container.style.top = "0";
      container.style.left = "0";
      container.style.minWidth = "100%";
      container.style.height = `${this.lineHeight}px`;
      container.style.lineHeight = `${this.lineHeight}px`;
      container.style.display = "none";
      container.style.whiteSpace = "pre";
      container.style.contain = "style";

      const gutter = doc.createElement("span");
      gutter.className = "irudd-editor-gutter";
      styleGutter(gutter);

      const content = doc.createElement("span");
      content.className = "irudd-editor-line-text";

      const trailingScrollRoom = doc.createElement("span");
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
    const charWidthPx = measureMonospaceAdvancePx(this.rowsLayer, scale);
    if (charWidthPx === undefined || gutterWidthPx <= 0) {
      return;
    }
    this.geometry = {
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

  private measureFastCaret(text: Text, offset: number): MeasuredCaret | undefined {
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
    return {
      xInSpacer,
      yInSpacer,
      charWidth,
      rect: undefined,
    };
  }

  private measureActiveCaret(
    text: Text,
    selection: SelectionRange,
    focused: boolean,
  ): MeasuredCaret | undefined {
    const needsMeasurement =
      (focused || this.pendingHorizontalRevealOffset === selection.head) &&
      this.pictureResolution === undefined;
    if (!needsMeasurement) {
      return undefined;
    }
    const fast = this.measureFastCaret(text, selection.head);
    if (fast) {
      return fast;
    }
    const rect = this.measureOffsetRect(text, selection.head);
    if (!rect) {
      return undefined;
    }
    const yInSpacer = (text.lineAt(selection.head).number - 1) * this.lineHeight;
    return { xInSpacer: undefined, yInSpacer, charWidth: rect.width, rect };
  }

  private applyHorizontalScroll(targetScrollLeft: number, scrollLeft: number): number | undefined {
    if (targetScrollLeft === scrollLeft) {
      return undefined;
    }
    this.host.scrollLeft = targetScrollLeft;
    return targetScrollLeft;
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
      return this.applyHorizontalScroll(
        computeRevealScrollLeft({
          caretX: measuredCaret.xInSpacer,
          lineTextStartX: geometry.gutterWidthPx,
          scrollLeft,
          viewportWidth: geometry.hostClientWidth,
        }),
        scrollLeft,
      );
    }
    const row = this.activeByLine.get(lineInfo.number);
    const caretRect =
      offset === selectionHead && measuredCaret?.rect !== undefined
        ? measuredCaret.rect
        : this.measureOffsetRect(text, offset);
    if (!row || !caretRect) {
      return undefined;
    }
    const hostRect = this.host.getBoundingClientRect();
    const scale = scaleFromRect(this.host, hostRect);
    const toContentX = (clientX: number): number =>
      (clientX - hostRect.left) / scale - this.host.clientLeft + scrollLeft;
    return this.applyHorizontalScroll(
      computeRevealScrollLeft({
        caretX: toContentX(caretRect.left),
        lineTextStartX: toContentX(row.content.getBoundingClientRect().left),
        scrollLeft,
        viewportWidth: this.host.clientWidth,
      }),
      scrollLeft,
    );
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
    } else if (measuredCaret.rect !== undefined) {
      const spacerRect = this.spacer.getBoundingClientRect();
      const scale = scaleFromRect(this.spacer, spacerRect);
      x = (measuredCaret.rect.left - spacerRect.left) / scale;
    } else {
      return;
    }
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
    this.caretBlinkVisible = true;
    this.drawCaret(true);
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
        this.drawCaret(this.caretBlinkVisible);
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
