import type { DocumentUri } from "@irudd-text/core";
import type { FileTreeModel } from "./file-tree-model.ts";
import { RowElement, TREE_ROW_HEIGHT_PX } from "./row-element.ts";
import { ScrollSpace } from "./scroll-space.ts";
import { scrollTopThatShowsRow, type ScrollAlignment } from "./scroll-target.ts";
import { findStickyHeaders, maxStickyHeaders, type StickyHeader } from "./sticky-headers.ts";
import type { FileTreeRow } from "./tree-rows.ts";

const OVERSCAN_ROWS = 12;
const MAX_POOLED_ROWS = 128;

export interface FileTreeViewOptions {
  readonly container: HTMLElement;
  readonly model: FileTreeModel;
  readonly onOpenFile: (uri: DocumentUri) => void;
  readonly onPressFile: (uri: DocumentUri, event: PointerEvent) => void;
}

export interface TreePlace {
  readonly path: string;
  readonly isFolder: boolean;
}

interface PlacedRow {
  readonly row: FileTreeRow;
  readonly rowIndex: number;
}

interface ScrollAnchor extends PlacedRow {
  readonly viewportTop: number;
}

function createLayer(className: string): HTMLDivElement {
  const layer = document.createElement("div");
  layer.className = className;
  layer.setAttribute("role", "none");
  return layer;
}

function placeInOrder(parent: HTMLElement, ordered: readonly HTMLElement[]): void {
  let next = parent.firstElementChild;
  for (const element of ordered) {
    if (element === next) {
      next = next.nextElementSibling;
    } else {
      parent.insertBefore(element, next);
    }
  }
}

export class FileTreeView {
  private readonly container: HTMLElement;
  private readonly model: FileTreeModel;
  private readonly options: FileTreeViewOptions;
  private readonly listening = new AbortController();
  private readonly stickyLayer = createLayer("tree-sticky");
  private readonly spacer = createLayer("tree-spacer");
  private readonly content = createLayer("tree-viewport");
  private readonly resizeObserver: ResizeObserver;
  private readonly scrollSpace = new ScrollSpace();
  private readonly renderedRows = new Map<string, RowElement>();
  private readonly rowPool: RowElement[] = [];
  private readonly rowByElement = new WeakMap<Element, RowElement>();
  private readonly keyActions: ReadonlyMap<string, () => void>;

  private viewportHeight = 0;
  private activeUri: DocumentUri | undefined;
  private openUris: ReadonlySet<DocumentUri> = new Set();
  private focused: PlacedRow | undefined;
  private anchor: ScrollAnchor | undefined;
  private stickyHeaders: readonly StickyHeader[] = [];
  private lastStickySignature = "";
  private lastNativeTop = 0;
  private scrollPaintFrame: number | undefined;
  private shownRootPath: string | undefined;
  private isMovingFocus = false;

  constructor(options: FileTreeViewOptions) {
    this.container = options.container;
    this.model = options.model;
    this.options = options;

    this.container.setAttribute("role", "tree");
    this.container.setAttribute("aria-label", "Files in this folder");
    this.stickyLayer.setAttribute("aria-hidden", "true");
    this.spacer.append(this.content);
    this.container.replaceChildren(this.stickyLayer, this.spacer);

    const activateFocused = (): void => this.activateFocusedRow();
    this.keyActions = new Map([
      ["ArrowDown", () => this.moveFocusBy(1)],
      ["ArrowUp", () => this.moveFocusBy(-1)],
      ["PageDown", () => this.moveFocusBy(this.rowsPerPage)],
      ["PageUp", () => this.moveFocusBy(-this.rowsPerPage)],
      ["Home", () => this.focusRow(0)],
      ["End", () => this.focusRow(this.model.getRowCount() - 1)],
      ["ArrowRight", () => this.expandOrEnterFocusedRow()],
      ["ArrowLeft", () => this.collapseOrLeaveFocusedRow()],
      ["Enter", activateFocused],
      [" ", activateFocused],
    ]);
    this.listenToContainer();

    this.resizeObserver = new ResizeObserver((entries) => {
      const height = entries.at(-1)?.borderBoxSize[0]?.blockSize ?? 0;
      this.handleViewportResize(height);
    });
    this.resizeObserver.observe(this.container);
  }

  setOpenFiles(openUris: ReadonlySet<DocumentUri>, activeUri: DocumentUri | undefined): void {
    this.openUris = openUris;
    this.activeUri = activeUri;
    if (!this.isShown) {
      return;
    }
    for (const rendered of this.renderedRows.values()) {
      const { row } = rendered;
      if (row.kind === "entry") {
        rendered.setFileState(this.isActive(row), this.openUris.has(row.entry.uri));
      }
    }
  }

  showRow(rowIndex: number, alignment: ScrollAlignment = "nearest"): void {
    const before = this.scrollSpace.contentTop;
    this.revealRow(rowIndex, alignment);
    if (this.scrollSpace.contentTop !== before) {
      this.paint();
    }
  }

  placeAt(target: EventTarget): TreePlace | undefined {
    const row = this.findRenderedRow(target)?.row ?? this.findStickyHeader(target)?.row;
    if (!row) {
      return undefined;
    }
    if (row.kind === "notice") {
      const isInRoot = row.directoryPath === this.model.getRootPath();
      return isInRoot ? undefined : { path: row.directoryPath, isFolder: true };
    }
    return {
      path: this.findClickedSegmentPath(target) ?? row.path,
      isFolder: row.entry.kind === "directory",
    };
  }

  render(): void {
    if (this.shownRootPath !== this.model.getRootPath()) {
      this.shownRootPath = this.model.getRootPath();
      this.focused = undefined;
      this.anchor = undefined;
      this.lastStickySignature = "";
      this.stickyLayer.replaceChildren();
      this.lastNativeTop = -1;
      this.scrollSpace.scrollTo(0);
    }
    if (!this.isShown) {
      this.viewportHeight = this.container.offsetHeight;
    }
    const scrollTop = this.scrollTopAfterChange();
    this.resizeScrollSpace();
    if (scrollTop !== undefined) {
      this.scrollSpace.scrollTo(scrollTop);
    }
    this.focused = this.placeFocusAfterChange();
    this.paint();
  }

  dispose(): void {
    if (this.scrollPaintFrame !== undefined) {
      cancelAnimationFrame(this.scrollPaintFrame);
      this.scrollPaintFrame = undefined;
    }
    this.listening.abort();
    this.resizeObserver.disconnect();
  }

  private scheduleScrollPaint(): void {
    if (this.scrollPaintFrame !== undefined) {
      return;
    }
    this.scrollPaintFrame = requestAnimationFrame(() => {
      this.scrollPaintFrame = undefined;
      this.paint();
    });
  }

  private listenToContainer(): void {
    const { signal } = this.listening;
    this.container.addEventListener(
      "scroll",
      () => {
        if (this.isShown) {
          const top = this.container.scrollTop;
          this.lastNativeTop = top;
          if (this.scrollSpace.followNativeScroll(top)) {
            this.scheduleScrollPaint();
          }
        }
      },
      { signal },
    );
    this.container.addEventListener(
      "scrollend",
      () => {
        if (this.isShown && this.scrollSpace.realignNativeTop()) {
          this.paint();
        }
      },
      { signal },
    );
    this.container.addEventListener(
      "keydown",
      (event) => {
        this.handleKeyDown(event);
      },
      { signal },
    );
    this.content.addEventListener(
      "click",
      (event) => {
        this.handleRowClick(event);
      },
      { signal },
    );
    this.content.addEventListener(
      "pointerdown",
      (event) => {
        const uri = this.findFile(event.target);
        if (event.button === 0 && uri !== undefined) {
          this.options.onPressFile(uri, event);
        }
      },
      { signal },
    );
    this.content.addEventListener(
      "focusin",
      (event) => {
        this.handleFocusIn(event);
      },
      { signal },
    );
    this.stickyLayer.addEventListener(
      "mousedown",
      (event) => {
        event.preventDefault();
      },
      { signal },
    );
    this.stickyLayer.addEventListener(
      "click",
      (event) => {
        this.handleStickyClick(event);
      },
      { signal },
    );
  }

  private get isShown(): boolean {
    return this.viewportHeight > 0;
  }

  private get rowsPerPage(): number {
    return Math.max(1, Math.floor(this.viewportHeight / TREE_ROW_HEIGHT_PX) - 1);
  }

  private handleViewportResize(height: number): void {
    this.viewportHeight = height;
    if (this.isShown) {
      this.resizeScrollSpace();
      this.paint();
    }
  }

  private resizeScrollSpace(): void {
    this.scrollSpace.resize(this.model.getRowCount() * TREE_ROW_HEIGHT_PX, this.viewportHeight);
  }

  private scrollTopAfterChange(): number | undefined {
    const { anchor } = this;
    if (!anchor || this.scrollSpace.contentTop === 0) {
      return undefined;
    }
    const rowIndex = this.model.indexOfRow(anchor.row);
    if (rowIndex !== undefined) {
      return rowIndex * TREE_ROW_HEIGHT_PX - anchor.viewportTop;
    }
    const ancestor = this.model.closestAncestorOf(anchor.row);
    return ancestor && !ancestor.expanded ? this.scrollTopFor(ancestor.rowIndex, "top") : undefined;
  }

  private placeFocusAfterChange(): PlacedRow | undefined {
    const { focused } = this;
    const lastRowIndex = this.model.getRowCount() - 1;
    if (!focused || lastRowIndex < 0) {
      return undefined;
    }
    let rowIndex = this.model.indexOfRow(focused.row);
    if (rowIndex === undefined) {
      const ancestor = this.model.closestAncestorOf(focused.row);
      rowIndex =
        ancestor && !ancestor.expanded
          ? ancestor.rowIndex
          : Math.min(focused.rowIndex, lastRowIndex);
    }
    return this.rowAt(rowIndex);
  }

  private rowAt(rowIndex: number): PlacedRow | undefined {
    const [row] = this.model.getRows(rowIndex, rowIndex + 1);
    return row && { row, rowIndex };
  }

  private paint(): void {
    if (!this.isShown) {
      return;
    }
    this.syncNativeScroll();
    const { contentTop, nativeTop } = this.scrollSpace;
    const firstVisible = Math.floor(contentTop / TREE_ROW_HEIGHT_PX);
    const endVisible = Math.ceil((contentTop + this.viewportHeight) / TREE_ROW_HEIGHT_PX);
    const firstRow = Math.max(0, firstVisible - OVERSCAN_ROWS);
    const rows = this.model
      .getRows(firstRow, endVisible + OVERSCAN_ROWS)
      .map((row, offset): PlacedRow => ({ row, rowIndex: firstRow + offset }));

    this.stickyHeaders = this.findStickyHeaders();
    this.paintRows(rows);
    const contentOffset = nativeTop + firstRow * TREE_ROW_HEIGHT_PX - contentTop;
    this.content.style.transform = `translateY(${contentOffset}px)`;
    this.paintStickyHeaders();
    this.anchor = this.findAnchor(rows);
    this.requestVisiblePages(rows, firstVisible, endVisible);
  }

  private syncNativeScroll(): void {
    const height = `${this.scrollSpace.nativeHeight}px`;
    const heightChanged = this.spacer.style.height !== height;
    if (heightChanged) {
      this.spacer.style.height = height;
    }
    if (heightChanged || this.scrollSpace.nativeTop !== this.lastNativeTop) {
      if (this.container.scrollTop !== this.scrollSpace.nativeTop) {
        this.container.scrollTop = this.scrollSpace.nativeTop;
      }
      const appliedTop = this.container.scrollTop;
      this.lastNativeTop = appliedTop;
      this.scrollSpace.acceptRoundedNativeTop(appliedTop);
    }
  }

  private findStickyHeaders(): readonly StickyHeader[] {
    return findStickyHeaders({
      scrollTop: this.scrollSpace.contentTop,
      viewportHeight: this.viewportHeight,
      rowHeight: TREE_ROW_HEIGHT_PX,
      getRowWithAncestors: (rowIndex) => this.model.getRowWithAncestors(rowIndex),
    });
  }

  private paintRows(visibleRows: readonly PlacedRow[]): void {
    const { focused } = this;
    const first = visibleRows[0];
    const last = visibleRows.at(-1);
    const parkedBefore = focused && first && focused.rowIndex < first.rowIndex ? [focused] : [];
    const parkedAfter = focused && last && focused.rowIndex > last.rowIndex ? [focused] : [];
    const wanted = [...parkedBefore, ...visibleRows, ...parkedAfter];
    const wantedKeys = new Set(wanted.map(({ row }) => row.key));
    const hadDomFocus = this.content.contains(document.activeElement);

    for (const [key, rendered] of this.renderedRows) {
      if (!wantedKeys.has(key)) {
        this.renderedRows.delete(key);
        rendered.element.remove();
        if (this.rowPool.length < MAX_POOLED_ROWS) {
          this.rowPool.push(rendered);
        }
      }
    }
    const tabStopKey = focused?.row.key ?? this.findTabStop(visibleRows)?.row.key;
    const elements = wanted.map((placed) => this.paintRow(placed, tabStopKey));
    placeInOrder(this.content, elements);
    if (hadDomFocus && focused) {
      this.focusElementOf(focused);
    }
  }

  private paintRow(placed: PlacedRow, tabStopKey: string | undefined): HTMLElement {
    const { row } = placed;
    let rendered = this.renderedRows.get(row.key);
    if (!rendered) {
      rendered = this.rowPool.pop() ?? new RowElement();
      this.rowByElement.set(rendered.element, rendered);
      this.renderedRows.set(row.key, rendered);
    }
    rendered.show(row, {
      active: this.isActive(row),
      open: row.kind === "entry" && this.openUris.has(row.entry.uri),
      focused: row.key === this.focused?.row.key,
      tabStop: row.key === tabStopKey,
      parked: placed === this.focused,
    });
    return rendered.element;
  }

  private findTabStop(visibleRows: readonly PlacedRow[]): PlacedRow | undefined {
    const firstUncovered =
      Math.ceil(this.scrollSpace.contentTop / TREE_ROW_HEIGHT_PX) + this.stickyHeaders.length;
    return visibleRows.find(({ rowIndex }) => rowIndex >= firstUncovered) ?? visibleRows[0];
  }

  private paintStickyHeaders(): void {
    const signature = this.stickyHeaders
      .map(
        ({ row, top }) =>
          `${row.key}@${top}:${row.path}:${row.names.join("/")}:${row.depth}:${row.loading}:${row.entry.isSymlink}`,
      )
      .join("|");
    if (signature === this.lastStickySignature) {
      return;
    }
    this.lastStickySignature = signature;
    if (this.stickyHeaders.length === 0) {
      this.stickyLayer.replaceChildren();
      return;
    }
    const headers = this.stickyHeaders.map(({ row, top }, slot) => {
      const header = new RowElement();
      header.show(row, {
        active: false,
        open: false,
        focused: false,
        tabStop: false,
        parked: false,
      });
      header.element.removeAttribute("role");
      header.element.removeAttribute("tabindex");
      header.element.style.top = `${top}px`;
      header.element.style.zIndex = String(this.stickyHeaders.length - slot);
      return header.element;
    });
    this.stickyLayer.replaceChildren(...headers);
  }

  private findAnchor(rows: readonly PlacedRow[]): ScrollAnchor | undefined {
    const { contentTop } = this.scrollSpace;
    const uncoveredTop = contentTop + this.stickyHeaders.length * TREE_ROW_HEIGHT_PX;
    const firstUncovered = Math.floor(uncoveredTop / TREE_ROW_HEIGHT_PX);
    const placed = rows.find(({ rowIndex }) => rowIndex >= firstUncovered);
    return placed && { ...placed, viewportTop: placed.rowIndex * TREE_ROW_HEIGHT_PX - contentTop };
  }

  private requestVisiblePages(
    rows: readonly PlacedRow[],
    firstVisible: number,
    endVisible: number,
  ): void {
    for (const { row, rowIndex } of rows) {
      const isVisible = rowIndex >= firstVisible && rowIndex < endVisible;
      if (isVisible && row.kind === "notice" && row.notice === "more") {
        queueMicrotask(() => {
          void this.model.loadMore(row.directoryPath);
        });
      }
    }
  }

  private isActive(row: FileTreeRow): boolean {
    return row.kind === "entry" && this.activeUri !== undefined && row.entry.uri === this.activeUri;
  }

  private scrollTopFor(rowIndex: number, alignment: ScrollAlignment): number {
    const ancestorCount = this.model.getRowWithAncestors(rowIndex)?.ancestors.length ?? 0;
    const maxHeaders = maxStickyHeaders(this.viewportHeight, TREE_ROW_HEIGHT_PX);
    return scrollTopThatShowsRow({
      rowTop: rowIndex * TREE_ROW_HEIGHT_PX,
      rowHeight: TREE_ROW_HEIGHT_PX,
      scrollTop: this.scrollSpace.contentTop,
      viewportHeight: this.viewportHeight,
      topInset: Math.min(ancestorCount, maxHeaders) * TREE_ROW_HEIGHT_PX,
      alignment,
    });
  }

  private revealRow(rowIndex: number, alignment: ScrollAlignment): void {
    this.resizeScrollSpace();
    const scrollTop = this.scrollTopFor(rowIndex, alignment);
    if (scrollTop !== this.scrollSpace.contentTop) {
      this.scrollSpace.scrollTo(scrollTop);
    }
  }

  private focusElementOf(placed: PlacedRow): void {
    const element = this.renderedRows.get(placed.row.key)?.element;
    if (element && element !== document.activeElement) {
      this.isMovingFocus = true;
      element.focus({ preventScroll: true });
      this.isMovingFocus = false;
    }
  }

  private focusRow(rowIndex: number): void {
    const placed = this.rowAt(rowIndex);
    if (!placed) {
      return;
    }
    this.focused = placed;
    this.revealRow(rowIndex, "nearest");
    this.paint();
    this.focusElementOf(placed);
  }

  private moveFocusBy(rowDelta: number): void {
    const lastRowIndex = this.model.getRowCount() - 1;
    const from = this.focused?.rowIndex ?? -1;
    this.focusRow(Math.max(0, Math.min(lastRowIndex, from + rowDelta)));
  }

  private findRenderedRow(target: EventTarget | null): RowElement | undefined {
    const element = target instanceof Element ? target.closest(".tree-row") : null;
    if (!element) {
      return undefined;
    }
    const rendered = this.rowByElement.get(element);
    return rendered && this.renderedRows.get(rendered.row.key) === rendered ? rendered : undefined;
  }

  private findFile(target: EventTarget | null): DocumentUri | undefined {
    const row = this.findRenderedRow(target)?.row;
    return row?.kind === "entry" && row.entry.kind === "file" ? row.entry.uri : undefined;
  }

  private handleFocusIn(event: FocusEvent): void {
    if (this.isMovingFocus) {
      return;
    }
    const rendered = this.findRenderedRow(event.target);
    const rowIndex = rendered && this.model.indexOfRow(rendered.row);
    if (!rendered || rowIndex === undefined) {
      return;
    }
    const cameFromOutside = !this.container.contains(event.relatedTarget as Node | null);
    if (rendered.row.key !== this.focused?.row.key) {
      this.focused = { row: rendered.row, rowIndex };
      this.paint();
    } else if (cameFromOutside && rendered.element.classList.contains("is-parked")) {
      this.revealRow(rowIndex, "nearest");
      this.paint();
    }
  }

  private handleRowClick(event: MouseEvent): void {
    const rendered = this.findRenderedRow(event.target);
    const rowIndex = rendered && this.model.indexOfRow(rendered.row);
    if (!rendered || rowIndex === undefined) {
      return;
    }
    this.focusRow(rowIndex);
    const segmentPath = this.findClickedSegmentPath(event.target);
    if (
      segmentPath !== undefined &&
      rendered.row.kind === "entry" &&
      rendered.row.expanded &&
      rendered.row.names.length > 1
    ) {
      this.model.collapseDirectorySegment(segmentPath);
      return;
    }
    this.activateFocusedRow();
  }

  private findStickyHeader(target: EventTarget | null): StickyHeader | undefined {
    const element = target instanceof Element ? target.closest(".tree-row") : null;
    return this.stickyHeaders[
      [...this.stickyLayer.children].findIndex((child) => child === element)
    ];
  }

  private handleStickyClick(event: MouseEvent): void {
    const header = this.findStickyHeader(event.target);
    if (!header) {
      return;
    }
    this.focused = { row: header.row, rowIndex: header.rowIndex };
    this.anchor = {
      row: header.row,
      rowIndex: header.rowIndex,
      viewportTop: this.stickyHeaders.indexOf(header) * TREE_ROW_HEIGHT_PX,
    };
    const segmentPath = this.findClickedSegmentPath(event.target);
    if (segmentPath !== undefined && header.row.names.length > 1) {
      this.model.collapseDirectorySegment(segmentPath);
    } else {
      this.model.collapseDirectory(header.row.path);
    }
    this.focusElementOf(this.focused);
  }

  private findClickedSegmentPath(target: EventTarget | null): string | undefined {
    const segment =
      target instanceof Element ? target.closest<HTMLElement>("[data-segment-path]") : null;
    return segment?.dataset["segmentPath"];
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || this.model.getRowCount() === 0) {
      return;
    }
    const action = this.keyActions.get(event.key);
    if (action) {
      event.preventDefault();
      action();
    }
  }

  private activateFocusedRow(): void {
    const row = this.focused?.row;
    if (row?.kind === "notice") {
      void this.model.retry(row.directoryPath);
    } else if (row?.entry.kind === "directory") {
      void this.model.toggleDirectory(row.path);
    } else if (row?.entry.kind === "file") {
      this.options.onOpenFile(row.entry.uri);
    }
  }

  private expandOrEnterFocusedRow(): void {
    const { focused } = this;
    if (focused?.row.kind !== "entry" || focused.row.entry.kind !== "directory") {
      return;
    }
    if (focused.row.expanded) {
      this.moveFocusBy(1);
    } else {
      void this.model.toggleDirectory(focused.row.path);
    }
  }

  private collapseOrLeaveFocusedRow(): void {
    const { focused } = this;
    if (!focused) {
      return;
    }
    if (focused.row.kind === "entry" && focused.row.expanded) {
      this.model.collapseDirectory(focused.row.path);
      return;
    }
    const parent = this.model.getRowWithAncestors(focused.rowIndex)?.ancestors.at(-1);
    if (parent) {
      this.focusRow(parent.rowIndex);
    }
  }
}
