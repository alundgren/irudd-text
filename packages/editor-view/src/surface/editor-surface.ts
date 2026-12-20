import {
  createSelection,
  type OutboundLocalEdit,
  type SelectionRange,
  type ViewportSnapshot,
} from "@irudd-text/core";
import { selectionFitsInWindow, type EditContextWindow } from "../edit-window.ts";
import { EditorController, type IncomingCommit } from "../editor-controller.service.ts";
import { PooledLineRenderer } from "../viewport/line-pool.ts";
import { EditContextBinding, type CompositionRange } from "./edit-context.ts";
import { handleSurfaceKeyDown } from "./keyboard.ts";

const DEFAULT_LINE_HEIGHT_PX = 20;
const VIEWPORT_REPORT_DEBOUNCE_MS = 100;

export interface EditorSurfaceOptions {
  readonly container: HTMLElement;
  readonly controller: EditorController;
  readonly lineHeight?: number | undefined;
  readonly onSaveRequest?: (() => void) | undefined;
  readonly onUndoRequest?: (() => void) | undefined;
  readonly onRedoRequest?: (() => void) | undefined;
  readonly onSelectionChange?: ((selection: SelectionRange) => void) | undefined;
  readonly onViewportChange?: ((snapshot: ViewportSnapshot) => void) | undefined;
}

export class EditorSurface {
  private readonly host: HTMLElement;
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
  private viewportTimer: ReturnType<typeof setTimeout> | undefined;
  private lastReportedSelection: SelectionRange | undefined;
  private readonly cleanups: Array<() => void> = [];

  constructor(options: EditorSurfaceOptions) {
    this.options = options;
    this.controller = options.controller;
    this.host = options.container;
    this.host.tabIndex = 0;
    this.host.setAttribute("role", "textbox");
    this.host.setAttribute("aria-multiline", "true");
    this.host.style.position = "relative";
    this.host.style.overflow = "auto";
    this.host.style.overflowAnchor = "none";
    this.host.style.outline = "none";

    const lineHeight = options.lineHeight ?? DEFAULT_LINE_HEIGHT_PX;
    this.renderer = new PooledLineRenderer(this.host, lineHeight);
    this.editContextBinding = new EditContextBinding({
      host: this.host,
      controller: this.controller,
      renderer: this.renderer,
      defaultLineHeight: lineHeight,
      onCompositionChange: (range) => {
        this.compositionRange = range;
      },
      onSyncNeeded: (forceEditContextSync, reportViewportNow) => {
        this.renderAndSync(forceEditContextSync, reportViewportNow);
      },
    });

    this.bindHostListeners();
    this.renderAndSync(false, true);
  }

  get currentEditWindow(): EditContextWindow {
    return this.editContextBinding.window;
  }

  focus(): void {
    this.host.focus({ preventScroll: true });
  }

  receiveCommit(commit: IncomingCommit): void {
    const applied = this.controller.receiveAuthorityCommit(commit);
    if (applied) {
      this.renderAndSync(true, true);
    }
  }

  resync(content: string, rev: number, selection?: SelectionRange): void {
    this.controller.resync(content, rev, selection);
    this.renderAndSync(true, true);
  }

  revealSelection(align: "nearest" | "center" = "nearest"): void {
    this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head, align);
    this.renderAndSync(false, true);
  }

  refresh(): void {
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
    this.renderer.destroy();
  }

  private scheduleRender(forceEditContextSync: boolean): void {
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
      this.renderAndSync(force, false);
    });
  }

  private bindHostListeners(): void {
    const onFocus = (): void => {
      this.focused = true;
      this.renderAndSync(false, false);
    };
    const onBlur = (): void => {
      this.focused = false;
      this.dragging = false;
      this.renderAndSync(false, true);
    };
    const onScroll = (): void => {
      this.scheduleRender(false);
    };
    const onMouseDown = (event: MouseEvent): void => {
      if (event.button !== 0 || this.controller.isComposing) {
        return;
      }
      event.preventDefault();
      this.host.focus({ preventScroll: true });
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
        onSaveRequest: this.options.onSaveRequest,
        onUndoRequest: this.options.onUndoRequest,
        onRedoRequest: this.options.onRedoRequest,
        onRevealSelection: () => this.revealSelection(),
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
      const selected = this.controller.getSelectedText();
      if (selected.length === 0) {
        return;
      }
      event.preventDefault();
      event.clipboardData?.setData("text/plain", selected);
    };
    const onCut = (event: ClipboardEvent): void => {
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
            this.scheduleRender(false);
          })
        : undefined;
    resizeObserver?.observe(this.host);

    this.host.addEventListener("focus", onFocus);
    this.host.addEventListener("blur", onBlur);
    this.host.addEventListener("scroll", onScroll);
    this.host.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    this.host.addEventListener("keydown", onKeyDown);
    this.host.addEventListener("beforeinput", onBeforeInput);
    this.host.addEventListener("copy", onCopy);
    this.host.addEventListener("cut", onCut);
    this.host.addEventListener("paste", onPaste);

    this.cleanups.push(() => {
      resizeObserver?.disconnect();
      this.host.removeEventListener("focus", onFocus);
      this.host.removeEventListener("blur", onBlur);
      this.host.removeEventListener("scroll", onScroll);
      this.host.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      this.host.removeEventListener("keydown", onKeyDown);
      this.host.removeEventListener("beforeinput", onBeforeInput);
      this.host.removeEventListener("copy", onCopy);
      this.host.removeEventListener("cut", onCut);
      this.host.removeEventListener("paste", onPaste);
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

  private renderAndSync(forceEditContextSync: boolean, reportViewportNow: boolean): void {
    this.renderer.render({
      text: this.controller.text,
      selection: this.controller.selection,
      compositionRange: this.compositionRange,
      focused: this.focused,
    });
    this.editContextBinding.sync(forceEditContextSync);
    this.emitSelectionIfChanged();
    this.scheduleViewportReport(reportViewportNow);
  }
}

export type { OutboundLocalEdit };
