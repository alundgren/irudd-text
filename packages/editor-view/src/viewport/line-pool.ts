import type { SelectionRange, Text } from "@irudd-text/core";
import type { SyntaxLines } from "../syntax/line-states.ts";
import { FarPicture } from "./far-picture.ts";
import { gutterColumnsFor, setGutterColumns, styleGutter } from "./gutter.ts";
import { HighlightPainter, type FoundText } from "./highlights.ts";
import { HORIZONTAL_REVEAL_MARGIN_PX, computeRevealScrollLeft } from "./horizontal-reveal.ts";
import { drawnScaleOf, hitTestTextPointToOffset, measureTextOffsetRect } from "./text-geometry.ts";
import { computeVisibleLineRange, type VisibleLineRange } from "./visible-range.ts";

const CURRENT_LINE_ATTRIBUTE = "data-current-line";

interface PooledRow {
  readonly container: HTMLDivElement;
  readonly gutter: HTMLSpanElement;
  readonly content: HTMLSpanElement;
  lineNumber: number;
  lastText: string;
  visible: boolean;
}

export type RevealAlign = "nearest" | "center";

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
  private readonly activeByLine = new Map<number, PooledRow>();
  private lastTotalHeight = 0;
  private lastGutterColumns = 0;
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
  }

  get textElement(): HTMLElement {
    return this.rowsLayer;
  }

  get contentElement(): HTMLElement {
    return this.spacer;
  }

  setLineHeight(lineHeight: number): void {
    this.lineHeight = lineHeight;
    this.caretElement.style.height = `${lineHeight}px`;
    this.lastTotalHeight = 0;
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

  render(options: {
    readonly text: Text;
    readonly selection: SelectionRange;
    readonly compositionRange?: { readonly from: number; readonly to: number } | undefined;
    readonly focused: boolean;
    readonly found?: FoundText | undefined;
    readonly syntax?: SyntaxLines | undefined;
  }): VisibleLineRange {
    const { text, selection, compositionRange, focused, found, syntax } = options;
    const totalHeight = Math.max(this.lineHeight, text.lines * this.lineHeight);
    if (totalHeight !== this.lastTotalHeight) {
      this.spacer.style.height = `${totalHeight}px`;
      this.lastTotalHeight = totalHeight;
    }
    const gutterColumns = gutterColumnsFor(text.lines);
    if (gutterColumns !== this.lastGutterColumns) {
      setGutterColumns(this.rowsLayer, gutterColumns);
      this.lastGutterColumns = gutterColumns;
    }

    if (this.revealOnceSized) {
      this.ensureOffsetVisible(text, this.revealOnceSized.offset, this.revealOnceSized.align);
    }
    const effectiveScrollTop = Math.max(0, this.host.scrollTop - this.spacer.offsetTop);
    const range = computeVisibleLineRange({
      scrollTop: effectiveScrollTop,
      viewportHeight: this.host.clientHeight || this.lineHeight * 30,
      lineHeight: this.lineHeight,
      totalLines: text.lines,
    });
    this.lastVisibleRange = range;

    this.activeByLine.clear();
    if (this.pictureResolution === undefined) {
      this.picture.hide();
      this.renderRows(text, range);
    } else {
      this.hideRowsFrom(0);
      const { lineHeight, pictureResolution: resolution } = this;
      this.picture.show({ text, range, syntax, lineHeight, resolution });
    }

    this.revealPendingOffsetHorizontally(text);
    this.painter.paint({
      text,
      activeByLine: this.activeByLine,
      visibleRange: this.lastVisibleRange,
      selection,
      compositionRange,
      found,
      syntax,
    });
    this.markCurrentLine(text, selection, focused);
    this.updateCaret(text, selection, focused);
    return range;
  }

  private renderRows(text: Text, range: VisibleLineRange): void {
    const neededRows = range.renderEndLine - range.renderStartLine + 1;
    this.ensurePoolSize(neededRows);
    this.hideRowsFrom(neededRows);
    for (const [index, row] of this.pool.slice(0, neededRows).entries()) {
      const lineNumber = range.renderStartLine + index;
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
  }

  private hideRowsFrom(first: number): void {
    for (const row of this.pool.slice(first)) {
      if (row.visible) {
        row.lineNumber = -1;
        row.visible = false;
        row.container.style.display = "none";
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

  private revealPendingOffsetHorizontally(text: Text): void {
    const pendingOffset = this.pendingHorizontalRevealOffset;
    if (pendingOffset === undefined || this.pictureResolution !== undefined) {
      return;
    }
    this.pendingHorizontalRevealOffset = undefined;
    const offset = Math.min(text.length, pendingOffset);
    const row = this.activeByLine.get(text.lineAt(offset).number);
    const caretRect = this.measureOffsetRect(text, offset);
    if (!row || !caretRect) {
      return;
    }
    const scale = drawnScaleOf(this.host);
    const hostLeft = this.host.getBoundingClientRect().left;
    const toContentX = (clientX: number): number =>
      (clientX - hostLeft) / scale - this.host.clientLeft + this.host.scrollLeft;
    const targetScrollLeft = computeRevealScrollLeft({
      caretX: toContentX(caretRect.left),
      lineTextStartX: toContentX(row.content.getBoundingClientRect().left),
      scrollLeft: this.host.scrollLeft,
      viewportWidth: this.host.clientWidth,
    });
    if (targetScrollLeft !== this.host.scrollLeft) {
      this.host.scrollLeft = targetScrollLeft;
    }
  }

  private markCurrentLine(text: Text, selection: SelectionRange, focused: boolean): void {
    const isMarked = focused && selection.anchor === selection.head;
    const currentLine = isMarked ? text.lineAt(selection.head).number : undefined;
    for (const [lineNumber, row] of this.activeByLine) {
      row.container.toggleAttribute(CURRENT_LINE_ATTRIBUTE, lineNumber === currentLine);
    }
    this.host.toggleAttribute(CURRENT_LINE_ATTRIBUTE, isMarked);
    if (currentLine !== undefined) {
      const top = this.spacer.offsetTop + (currentLine - 1) * this.lineHeight;
      this.host.style.setProperty("--irudd-current-line-top", `${top}px`);
      this.host.style.setProperty("--irudd-line-height", `${this.lineHeight}px`);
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
    const scale = drawnScaleOf(this.spacer);
    const spacerRect = this.spacer.getBoundingClientRect();
    const x = (caretRect.left - spacerRect.left) / scale;
    const y = (text.lineAt(selection.head).number - 1) * this.lineHeight;
    const place = `translate(${x}px, ${y}px)`;
    const hasMoved = this.caretElement.style.transform !== place;
    this.caretElement.style.display = "block";
    this.caretElement.style.transform = place;
    if (hasMoved) {
      for (const blinking of this.caretElement.getAnimations()) {
        blinking.currentTime = 0;
      }
    }
  }
}
