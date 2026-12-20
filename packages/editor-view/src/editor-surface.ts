import {
  createSelection,
  type OutboundLocalEdit,
  type SelectionRange,
  type ViewportSnapshot,
} from "@irudd-text/core";
import { EditorController, type IncomingCommit } from "./controller.ts";
import {
  computeEditWindow,
  selectionFitsInWindow,
  shouldRecenterWindow,
  toDocumentOffset,
  toWindowOffset,
  type EditContextWindow,
} from "./edit-window.ts";
import { PooledLineRenderer } from "./viewport-pool.ts";

const DEFAULT_LINE_HEIGHT_PX = 20;
const PAGE_SCROLL_LINES = 20;
const VIEWPORT_REPORT_DEBOUNCE_MS = 100;

interface EditContextLike extends EventTarget {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  updateText(rangeStart: number, rangeEnd: number, text: string): void;
  updateSelection(start: number, end: number): void;
  updateControlBounds(controlBounds: DOMRect): void;
  updateSelectionBounds(selectionBounds: DOMRect): void;
  updateCharacterBounds(rangeStart: number, characterBounds: DOMRect[]): void;
}

interface TextUpdateEventLike extends Event {
  readonly updateRangeStart: number;
  readonly updateRangeEnd: number;
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

interface CharacterBoundsUpdateEventLike extends Event {
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

type EditContextCtor = new (init?: {
  readonly text?: string;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
}) => EditContextLike;

interface EditContextHostElement extends HTMLElement {
  editContext?: EditContextLike | null;
}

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

function isPrimaryModifier(event: KeyboardEvent): boolean {
  const isMac = navigator.platform.toLowerCase().includes("mac");
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

function isAltGrChord(event: KeyboardEvent): boolean {
  return event.getModifierState("AltGraph") || (event.ctrlKey && event.altKey);
}

export class EditorSurface {
  private readonly host: EditContextHostElement;
  private readonly controller: EditorController;
  private readonly renderer: PooledLineRenderer;
  private readonly options: EditorSurfaceOptions;
  private readonly editContext: EditContextLike | undefined;
  private editWindow: EditContextWindow;
  private compositionRange: { readonly from: number; readonly to: number } | undefined;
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
    this.host = options.container as EditContextHostElement;
    this.host.tabIndex = 0;
    this.host.setAttribute("role", "textbox");
    this.host.setAttribute("aria-multiline", "true");
    this.host.style.position = "relative";
    this.host.style.overflow = "auto";
    this.host.style.overflowAnchor = "none";
    this.host.style.outline = "none";

    this.renderer = new PooledLineRenderer(this.host, options.lineHeight ?? DEFAULT_LINE_HEIGHT_PX);
    this.editWindow = computeEditWindow(this.controller.text, this.controller.selection);

    const EditContextGlobal = (globalThis as { readonly EditContext?: EditContextCtor })
      .EditContext;
    if (EditContextGlobal) {
      const wasFocused = document.activeElement === this.host;
      if (wasFocused) {
        this.host.blur();
      }
      this.editContext = new EditContextGlobal({
        text: this.editWindow.text,
        selectionStart: toWindowOffset(this.controller.selection.anchor, this.editWindow),
        selectionEnd: toWindowOffset(this.controller.selection.head, this.editWindow),
      });
      this.host.editContext = this.editContext;
      this.bindEditContextListeners(this.editContext);
      if (wasFocused) {
        this.host.focus({ preventScroll: true });
      }
    }

    this.bindHostListeners();
    this.renderAndSync(false, true);
  }

  get currentEditWindow(): EditContextWindow {
    return this.editWindow;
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
    if (this.editContext) {
      this.host.editContext = null;
    }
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

  private bindEditContextListeners(editContext: EditContextLike): void {
    const onTextUpdate = (rawEvent: Event): void => {
      const event = rawEvent as TextUpdateEventLike;
      const normalizedText = event.text.replace(/\r\n/g, "\n");
      const docFrom = toDocumentOffset(event.updateRangeStart, this.editWindow);
      const docTo = toDocumentOffset(event.updateRangeEnd, this.editWindow);

      const nextWindowText =
        this.editWindow.text.slice(0, event.updateRangeStart) +
        normalizedText +
        this.editWindow.text.slice(event.updateRangeEnd);
      const nextEndOffset = this.editWindow.startOffset + nextWindowText.length;
      const tentativeWindow: EditContextWindow = {
        ...this.editWindow,
        endOffset: nextEndOffset,
        text: nextWindowText,
      };
      const nextSelection = createSelection(
        toDocumentOffset(event.selectionStart, tentativeWindow),
        toDocumentOffset(event.selectionEnd, tentativeWindow),
      );

      const applied = this.controller.applyLocalReplace(
        docFrom,
        docTo,
        normalizedText,
        nextSelection,
      );
      if (!applied) {
        this.renderAndSync(true, false);
        return;
      }

      const endLine = this.controller.text.lineAt(
        Math.min(this.controller.text.length, nextEndOffset),
      ).number;
      this.editWindow = {
        ...tentativeWindow,
        endLine,
      };
      if (this.controller.isComposing) {
        this.compositionRange = {
          from: docFrom,
          to: docFrom + normalizedText.length,
        };
      }
      this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head);
      this.renderAndSync(false, false);
    };

    const onCompositionStart = (): void => {
      this.controller.beginComposition();
      const head = this.controller.selection.head;
      this.compositionRange = { from: head, to: head };
    };

    const onCompositionEnd = (): void => {
      this.compositionRange = undefined;
      this.controller.endComposition();
      this.renderAndSync(true, true);
    };

    const onCharacterBoundsUpdate = (rawEvent: Event): void => {
      const event = rawEvent as CharacterBoundsUpdateEventLike;
      const bounds: DOMRect[] = [];
      for (let index = event.rangeStart; index < event.rangeEnd; index++) {
        const docOffset = toDocumentOffset(index, this.editWindow);
        const rect = this.renderer.measureOffsetRect(this.controller.text, docOffset);
        bounds.push(rect ?? new DOMRect(0, 0, 0, DEFAULT_LINE_HEIGHT_PX));
      }
      editContext.updateCharacterBounds(event.rangeStart, bounds);
    };

    editContext.addEventListener("textupdate", onTextUpdate);
    editContext.addEventListener("compositionstart", onCompositionStart);
    editContext.addEventListener("compositionend", onCompositionEnd);
    editContext.addEventListener("characterboundsupdate", onCharacterBoundsUpdate);

    this.cleanups.push(() => {
      editContext.removeEventListener("textupdate", onTextUpdate);
      editContext.removeEventListener("compositionstart", onCompositionStart);
      editContext.removeEventListener("compositionend", onCompositionEnd);
      editContext.removeEventListener("characterboundsupdate", onCharacterBoundsUpdate);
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
      this.handleKeyDown(event);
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
        !selectionFitsInWindow(this.controller.selection, this.editWindow)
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

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.controller.isComposing || event.isComposing || event.keyCode === 229) {
      return;
    }
    if (isAltGrChord(event)) {
      return;
    }
    if (isPrimaryModifier(event)) {
      this.handleShortcutKey(event);
      return;
    }
    this.handleNavigationOrEditKey(event);
  }

  private handleShortcutKey(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      this.options.onSaveRequest?.();
      return;
    }
    if (key === "z" && !event.shiftKey) {
      event.preventDefault();
      this.options.onUndoRequest?.();
      return;
    }
    if ((key === "z" && event.shiftKey) || key === "y") {
      event.preventDefault();
      this.options.onRedoRequest?.();
      return;
    }
    if (key === "a") {
      event.preventDefault();
      this.controller.selectAll();
      this.renderAndSync(false, true);
      return;
    }
    if (key === "home") {
      event.preventDefault();
      const anchor = event.shiftKey ? this.controller.selection.anchor : 0;
      this.controller.setSelection(createSelection(anchor, 0));
      this.revealSelection();
      return;
    }
    if (key === "end") {
      event.preventDefault();
      const end = this.controller.text.length;
      const anchor = event.shiftKey ? this.controller.selection.anchor : end;
      this.controller.setSelection(createSelection(anchor, end));
      this.revealSelection();
    }
  }

  private handleNavigationOrEditKey(event: KeyboardEvent): void {
    const shift = event.shiftKey;
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        this.controller.moveCaretHorizontal(-1, shift);
        break;
      case "ArrowRight":
        event.preventDefault();
        this.controller.moveCaretHorizontal(1, shift);
        break;
      case "ArrowUp":
        event.preventDefault();
        this.controller.moveCaretVertical(-1, shift);
        break;
      case "ArrowDown":
        event.preventDefault();
        this.controller.moveCaretVertical(1, shift);
        break;
      case "Home":
        event.preventDefault();
        this.controller.moveCaretLineBoundary("start", shift);
        break;
      case "End":
        event.preventDefault();
        this.controller.moveCaretLineBoundary("end", shift);
        break;
      case "PageUp":
        event.preventDefault();
        this.controller.moveCaretVertical(-PAGE_SCROLL_LINES, shift);
        break;
      case "PageDown":
        event.preventDefault();
        this.controller.moveCaretVertical(PAGE_SCROLL_LINES, shift);
        break;
      case "Enter":
        event.preventDefault();
        this.controller.replaceSelection("\n");
        break;
      case "Tab":
        if (shift) {
          return;
        }
        event.preventDefault();
        this.controller.replaceSelection("  ");
        break;
      case "Backspace":
        event.preventDefault();
        this.controller.deleteBackward();
        break;
      case "Delete":
        event.preventDefault();
        this.controller.deleteForward();
        break;
      default:
        return;
    }
    this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head);
    this.renderAndSync(true, false);
  }

  private syncEditContext(forceTextSync: boolean): void {
    if (!this.editContext || this.controller.isComposing) {
      return;
    }
    const needsRecenter =
      forceTextSync ||
      shouldRecenterWindow(this.controller.text, this.controller.selection, this.editWindow);
    if (needsRecenter) {
      this.editWindow = computeEditWindow(this.controller.text, this.controller.selection);
      if (this.editContext.text !== this.editWindow.text) {
        this.editContext.updateText(0, this.editContext.text.length, this.editWindow.text);
      }
    }
    const selStart = toWindowOffset(this.controller.selection.anchor, this.editWindow);
    const selEnd = toWindowOffset(this.controller.selection.head, this.editWindow);
    if (this.editContext.selectionStart !== selStart || this.editContext.selectionEnd !== selEnd) {
      this.editContext.updateSelection(selStart, selEnd);
    }
    this.editContext.updateControlBounds(this.host.getBoundingClientRect());
    const caretRect = this.renderer.measureOffsetRect(
      this.controller.text,
      this.controller.selection.head,
    );
    if (caretRect) {
      this.editContext.updateSelectionBounds(caretRect);
    }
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
    this.syncEditContext(forceEditContextSync);
    this.emitSelectionIfChanged();
    this.scheduleViewportReport(reportViewportNow);
  }
}

export type { OutboundLocalEdit };
