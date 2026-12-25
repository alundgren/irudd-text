import {
  createSelection,
  normalizeSelection,
  type ChangeSet,
  type OutboundLocalEdit,
  type SelectionRange,
  type ViewportSnapshot,
} from "@irudd-text/core";
import { selectionFitsInWindow } from "../edit-window.ts";
import { EditorController, type IncomingCommit } from "../editor-controller.ts";
import { SyntaxLines } from "../syntax/line-states.ts";
import type { Language } from "../syntax/tokens.ts";
import type { FoundText, TextSpan } from "../viewport/highlights.ts";
import { PooledLineRenderer, type RevealAlign } from "../viewport/line-pool.ts";
import { EditContextBinding, type CompositionRange } from "./edit-context.ts";
import { handleSurfaceKeyDown } from "./keyboard.ts";

const DEFAULT_LINE_HEIGHT_PX = 20;
const VIEWPORT_REPORT_DEBOUNCE_MS = 100;

export interface TextDescription {
  readonly language?: Language | undefined;
  readonly label?: string | undefined;
}

export interface EditorSurfaceOptions extends TextDescription {
  readonly container: HTMLElement;
  readonly controller: EditorController;
  readonly lineHeight?: number | undefined;
  readonly deferInitialRender?: boolean | undefined;
  readonly onSelectionChange?: ((selection: SelectionRange) => void) | undefined;
  readonly onViewportChange?: ((snapshot: ViewportSnapshot) => void) | undefined;
}

export class EditorSurface {
  private readonly host: HTMLElement;
  private readonly rowsElement: HTMLElement;
  readonly textElement: HTMLElement;
  private syntax: SyntaxLines | undefined;
  private found: FoundText | undefined;
  private readonly controller: EditorController;
  private readonly renderer: PooledLineRenderer;
  private readonly editContextBinding: EditContextBinding;
  private readonly options: EditorSurfaceOptions;
  private compositionRange: CompositionRange | undefined;
  private dragging = false;
  private dragAnchorOffset = 0;
  private focused = false;
  private rafId: number | undefined;
  private pendingForceSync = false;
  private batchDepth = 0;
  private batchedRender:
    | { forceEditContextSync: boolean; reportViewportNow: boolean; keepBlink: boolean }
    | undefined;
  private batchedViewportOnly = false;
  private pendingScrollLeft: number | undefined;
  private viewportTimer: ReturnType<typeof setTimeout> | undefined;
  private lastReportedSelection: SelectionRange | undefined;
  private readonly cleanups: Array<() => void> = [];

  constructor(options: EditorSurfaceOptions) {
    this.options = options;
    this.controller = options.controller;
    this.host = options.container;
    this.host.style.position = "relative";
    this.host.style.overflow = "auto";
    this.host.style.overflowAnchor = "none";

    const lineHeight = options.lineHeight ?? DEFAULT_LINE_HEIGHT_PX;
    this.renderer = new PooledLineRenderer(this.host, lineHeight);
    this.rowsElement = this.renderer.textElement;
    this.rowsElement.tabIndex = -1;
    this.rowsElement.setAttribute("role", "textbox");
    this.rowsElement.setAttribute("aria-multiline", "true");
    this.rowsElement.style.outline = "none";
    this.rowsElement.style.caretColor = "transparent";

    const inputElement = document.createElement("div");
    inputElement.className = "irudd-editor-input";
    inputElement.tabIndex = 0;
    inputElement.setAttribute("aria-hidden", "true");
    inputElement.style.position = "fixed";
    inputElement.style.top = "0";
    inputElement.style.left = "0";
    inputElement.style.width = "0";
    inputElement.style.height = "0";
    inputElement.style.overflow = "hidden";
    inputElement.style.opacity = "0";
    inputElement.style.pointerEvents = "none";
    inputElement.style.contain = "strict";
    inputElement.style.outline = "none";
    inputElement.style.caretColor = "transparent";
    this.host.appendChild(inputElement);
    this.textElement = inputElement;

    this.describeText(options);
    this.editContextBinding = new EditContextBinding({
      host: this.textElement,
      boundsHost: this.host,
      controller: this.controller,
      renderer: this.renderer,
      defaultLineHeight: lineHeight,
      onCompositionChange: (range) => {
        this.compositionRange = range;
      },
      onSyncNeeded: (forceEditContextSync, reportViewportNow, deferBoundsUpdate) => {
        this.renderAndSync(forceEditContextSync, reportViewportNow, false, deferBoundsUpdate);
      },
    });

    this.bindHostListeners();
    if (!options.deferInitialRender) {
      this.renderAndSync(false, true);
    }
  }

  get contentElement(): HTMLElement {
    return this.renderer.contentElement;
  }

  focus(): void {
    this.textElement.focus({ preventScroll: true });
  }

  textChanged(change: ChangeSet | undefined): void {
    this.syntax?.textChanged(this.controller.text, change);
  }

  describeAs(description: TextDescription): void {
    this.describeText(description);
    this.renderAndSync(false, false);
  }

  private describeText({ label, language }: TextDescription): void {
    this.syntax = language && new SyntaxLines(language);
    this.rowsElement.setAttribute("aria-label", label ?? "Text");
  }

  setLineHeight(lineHeight: number): void {
    this.renderer.setLineHeight(lineHeight);
    this.renderAndSync(false, true);
  }

  setPictured(resolution: number | undefined): void {
    this.renderer.setPictured(resolution);
    this.renderAndSync(false, false);
  }

  setSpaceBelow(pixels: number): void {
    this.renderer.setSpaceBelow(pixels);
  }

  setFoundText(found: FoundText | undefined): void {
    this.found = found;
    this.renderAndSync(false, false);
  }

  reportViewport(): void {
    if (this.batchDepth > 0) {
      if (this.batchedRender) {
        this.batchedRender.reportViewportNow = true;
      } else {
        this.batchedViewportOnly = true;
      }
      return;
    }
    this.scheduleViewportReport(true);
  }

  batch(work: () => void): void {
    this.batchDepth++;
    try {
      work();
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0) {
        const pending = this.batchedRender;
        const viewportOnly = this.batchedViewportOnly;
        this.batchedRender = undefined;
        this.batchedViewportOnly = false;
        if (pending) {
          this.renderAndSync(
            pending.forceEditContextSync,
            pending.reportViewportNow || viewportOnly,
            pending.keepBlink,
          );
        } else if (viewportOnly) {
          this.scheduleViewportReport(true);
        }
      }
    }
  }

  receiveCommit(commit: IncomingCommit): void {
    const textBefore = this.controller.text;
    const selectionBefore = this.controller.selection;
    const applied = this.controller.receiveAuthorityCommit(commit);
    if (!applied) {
      return;
    }
    const unchangedDisplay =
      this.controller.text === textBefore &&
      this.controller.selection.anchor === selectionBefore.anchor &&
      this.controller.selection.head === selectionBefore.head;
    if (unchangedDisplay) {
      if (this.viewportTimer === undefined) {
        this.scheduleViewportReport(false);
      }
      return;
    }
    this.renderAndSync(true, true);
  }

  resync(content: string, rev: number, selection?: SelectionRange): void {
    this.controller.resync(content, rev, selection);
    this.renderAndSync(true, true);
  }

  revealSelection(align: RevealAlign = "nearest"): void {
    this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head, align);
    this.renderAndSync(false, true);
  }

  get selectedText(): { readonly selection: TextSpan; readonly text: string } {
    return {
      selection: normalizeSelection(this.controller.selection),
      text: this.controller.getSelectedText(),
    };
  }

  select(span: TextSpan): void {
    this.controller.setSelection(createSelection(span.from, span.to));
    this.revealSelection();
  }

  reveal(offset: number): void {
    this.renderer.ensureOffsetVisible(this.controller.text, offset);
    this.renderAndSync(false, true);
  }

  refresh(): void {
    this.renderer.invalidateGeometry();
    this.renderAndSync(true, true);
  }

  restoreScroll(top: number, left: number): void {
    this.renderer.invalidateGeometry();
    this.renderer.prepareHeight(this.controller.text);
    this.host.scrollTop = top;
    this.pendingScrollLeft = left;
    this.renderAndSync(true, true);
  }

  destroy(): void {
    if (this.rafId !== undefined) {
      cancelAnimationFrame(this.rafId);
      this.rafId = undefined;
    }
    if (this.viewportTimer !== undefined) {
      clearTimeout(this.viewportTimer);
      this.viewportTimer = undefined;
    }
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups.length = 0;
    this.editContextBinding.destroy();
    this.textElement.remove();
    this.renderer.destroy();
  }

  private scheduleRender(forceEditContextSync: boolean, keepBlink = false): void {
    if (forceEditContextSync) {
      this.pendingForceSync = true;
    }
    if (this.rafId !== undefined) {
      return;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = undefined;
      const force = this.pendingForceSync;
      this.pendingForceSync = false;
      this.renderAndSync(force, false, keepBlink);
    });
  }

  private bindHostListeners(): void {
    const onRowsFocus = (): void => {
      this.textElement.focus({ preventScroll: true });
    };
    const onFocus = (): void => {
      this.focused = true;
      this.renderer.invalidateGeometry();
      this.renderAndSync(false, false);
    };
    const onBlur = (): void => {
      this.focused = false;
      this.dragging = false;
      this.renderAndSync(false, true);
    };
    const onScroll = (): void => {
      this.scheduleRender(false, true);
    };
    const onMouseDown = (event: MouseEvent): void => {
      const isOnText =
        event.target === this.host ||
        this.rowsElement.contains(event.target as Node) ||
        this.textElement.contains(event.target as Node);
      if (event.button !== 0 || this.controller.isComposing || !isOnText) {
        return;
      }
      event.preventDefault();
      this.textElement.focus({ preventScroll: true });
      const offset = this.renderer.hitTestPointToOffset(
        this.controller.text,
        event.clientX,
        event.clientY,
      );
      this.dragging = true;
      this.dragAnchorOffset = event.shiftKey ? this.controller.selection.anchor : offset;
      this.controller.setSelection(createSelection(this.dragAnchorOffset, offset));
      this.renderAndSync(false, false);
    };
    const onMouseMove = (event: MouseEvent): void => {
      if (!this.dragging) {
        return;
      }
      const offset = this.renderer.hitTestPointToOffset(
        this.controller.text,
        event.clientX,
        event.clientY,
      );
      this.controller.setSelection(createSelection(this.dragAnchorOffset, offset));
      this.scheduleRender(false);
    };
    const onMouseUp = (): void => {
      if (!this.dragging) {
        return;
      }
      this.dragging = false;
      this.renderAndSync(false, true);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      handleSurfaceKeyDown(event, {
        controller: this.controller,
        onRenderAndSync: (force, reportNow) => this.renderAndSync(force, reportNow),
        onEnsureCaretVisible: () => {
          this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head);
        },
      });
    };
    const onBeforeInput = (event: InputEvent): void => {
      if (this.controller.isComposing) {
        return;
      }
      if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") {
        event.preventDefault();
        this.controller.replaceSelection("\n");
        this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head);
        this.renderAndSync(true, false);
        return;
      }
      if (
        event.inputType === "insertText" &&
        typeof event.data === "string" &&
        !selectionFitsInWindow(this.controller.selection, this.editContextBinding.window)
      ) {
        event.preventDefault();
        this.controller.replaceSelection(event.data);
        this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head);
        this.renderAndSync(true, false);
      }
    };
    const onCopy = (event: ClipboardEvent): void => {
      if (!this.focused) {
        return;
      }
      const selected = this.controller.getSelectedText();
      if (selected.length === 0) {
        return;
      }
      event.preventDefault();
      event.clipboardData?.setData("text/plain", selected);
    };
    const onCut = (event: ClipboardEvent): void => {
      if (!this.focused) {
        return;
      }
      const selected = this.controller.getSelectedText();
      if (selected.length === 0) {
        return;
      }
      event.preventDefault();
      event.clipboardData?.setData("text/plain", selected);
      this.controller.replaceSelection("");
      this.renderAndSync(true, false);
    };
    const onPaste = (event: ClipboardEvent): void => {
      if (!this.focused) {
        return;
      }
      const pasted = event.clipboardData?.getData("text/plain");
      if (!pasted) {
        return;
      }
      event.preventDefault();
      this.controller.replaceSelection(pasted);
      this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head);
      this.renderAndSync(true, false);
    };

    const resizeObserver =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            this.renderer.invalidateGeometry();
            this.scheduleRender(false);
          })
        : undefined;
    resizeObserver?.observe(this.host);

    this.rowsElement.addEventListener("focus", onRowsFocus);
    this.textElement.addEventListener("focus", onFocus);
    this.textElement.addEventListener("blur", onBlur);
    this.host.addEventListener("scroll", onScroll);
    this.host.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    this.textElement.addEventListener("keydown", onKeyDown);
    this.textElement.addEventListener("beforeinput", onBeforeInput);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);

    this.cleanups.push(() => {
      resizeObserver?.disconnect();
      this.rowsElement.removeEventListener("focus", onRowsFocus);
      this.textElement.removeEventListener("focus", onFocus);
      this.textElement.removeEventListener("blur", onBlur);
      this.host.removeEventListener("scroll", onScroll);
      this.host.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      this.textElement.removeEventListener("keydown", onKeyDown);
      this.textElement.removeEventListener("beforeinput", onBeforeInput);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
    });
  }

  private emitSelectionIfChanged(): void {
    const current = this.controller.selection;
    if (
      this.lastReportedSelection &&
      this.lastReportedSelection.anchor === current.anchor &&
      this.lastReportedSelection.head === current.head
    ) {
      return;
    }
    this.lastReportedSelection = current;
    this.options.onSelectionChange?.(current);
  }

  private scheduleViewportReport(immediate: boolean): void {
    if (!this.options.onViewportChange) {
      return;
    }
    const reportNow = (): void => {
      if (this.viewportTimer !== undefined) {
        clearTimeout(this.viewportTimer);
        this.viewportTimer = undefined;
      }
      const visible = this.renderer.visibleRange;
      const snapshot = this.controller.buildViewportSnapshot(
        visible.firstVisibleLine,
        visible.lastVisibleLine,
      );
      this.options.onViewportChange?.(snapshot);
    };
    if (immediate) {
      reportNow();
      return;
    }
    if (this.viewportTimer !== undefined) {
      clearTimeout(this.viewportTimer);
    }
    this.viewportTimer = setTimeout(reportNow, VIEWPORT_REPORT_DEBOUNCE_MS);
  }

  private renderAndSync(
    forceEditContextSync: boolean,
    reportViewportNow: boolean,
    keepBlink = false,
    deferBoundsUpdate = false,
  ): void {
    if (this.batchDepth > 0) {
      if (this.batchedRender) {
        this.batchedRender.forceEditContextSync ||= forceEditContextSync;
        this.batchedRender.reportViewportNow ||= reportViewportNow;
        this.batchedRender.keepBlink &&= keepBlink;
      } else {
        this.batchedRender = { forceEditContextSync, reportViewportNow, keepBlink };
      }
      return;
    }
    const scrollLeft = this.pendingScrollLeft;
    this.pendingScrollLeft = undefined;
    this.renderer.render({
      text: this.controller.text,
      selection: this.controller.selection,
      compositionRange: this.compositionRange,
      focused: this.focused,
      found: this.found,
      syntax: this.syntax,
      keepBlink,
      scrollLeft,
    });
    this.editContextBinding.sync(
      forceEditContextSync,
      this.renderer.lastMeasuredCaretRect,
      this.renderer.cachedControlBounds,
      keepBlink,
      deferBoundsUpdate,
    );
    this.emitSelectionIfChanged();
    this.scheduleViewportReport(reportViewportNow);
  }
}

export type { OutboundLocalEdit };
