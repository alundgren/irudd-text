import {
  createSelection,
  type OutboundLocalEdit,
  type SelectionRange,
  type ViewportSnapshot,
} from "@irudd-text/core";
import { EditorController, type IncomingCommit } from "./controller.ts";
import {
  computeEditWindow,
  shouldRecenterWindow,
  toDocumentOffset,
  toWindowOffset,
  type EditContextWindow,
} from "./edit-window.ts";
import { PooledLineRenderer } from "./viewport-pool.ts";

const DEFAULT_LINE_HEIGHT_PX = 20;
const PAGE_SCROLL_LINES = 20;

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
    this.host.style.outline = "none";

    this.renderer = new PooledLineRenderer(this.host, options.lineHeight ?? DEFAULT_LINE_HEIGHT_PX);
    this.editWindow = computeEditWindow(this.controller.text, this.controller.selection);

    const EditContextGlobal = (globalThis as { readonly EditContext?: EditContextCtor })
      .EditContext;
    if (EditContextGlobal) {
      this.editContext = new EditContextGlobal({
        text: this.editWindow.text,
        selectionStart: toWindowOffset(this.controller.selection.anchor, this.editWindow),
        selectionEnd: toWindowOffset(this.controller.selection.head, this.editWindow),
      });
      this.host.editContext = this.editContext;
      this.bindEditContextListeners(this.editContext);
    }

    this.bindHostListeners();
    this.renderAndSync(false);
  }

  get currentEditWindow(): EditContextWindow {
    return this.editWindow;
  }

  focus(): void {
    this.host.focus();
  }

  receiveCommit(commit: IncomingCommit): void {
    const applied = this.controller.receiveAuthorityCommit(commit);
    if (applied) {
      this.renderAndSync(true);
    }
  }

  resync(content: string, rev: number, selection?: SelectionRange): void {
    this.controller.resync(content, rev, selection);
    this.renderAndSync(true);
  }

  revealSelection(): void {
    this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head);
    this.renderAndSync(false);
  }

  refresh(): void {
    this.renderAndSync(true);
  }

  destroy(): void {
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups.length = 0;
    if (this.editContext) {
      this.host.editContext = null;
    }
    this.renderer.destroy();
  }

  private bindEditContextListeners(editContext: EditContextLike): void {
    const onTextUpdate = (rawEvent: Event): void => {
      const event = rawEvent as TextUpdateEventLike;
      const docFrom = toDocumentOffset(event.updateRangeStart, this.editWindow);
      const docTo = toDocumentOffset(event.updateRangeEnd, this.editWindow);
      const nextWindowText =
        this.editWindow.text.slice(0, event.updateRangeStart) +
        event.text +
        this.editWindow.text.slice(event.updateRangeEnd);
      this.editWindow = {
        ...this.editWindow,
        endOffset: this.editWindow.startOffset + nextWindowText.length,
        text: nextWindowText,
      };
      const nextSelection = createSelection(
        toDocumentOffset(event.selectionStart, this.editWindow),
        toDocumentOffset(event.selectionEnd, this.editWindow),
      );
      if (this.controller.isComposing) {
        this.compositionRange = {
          from: docFrom,
          to: docFrom + event.text.length,
        };
      }
      this.controller.applyLocalReplace(docFrom, docTo, event.text, nextSelection);
      this.renderAndSync(false);
    };

    const onCompositionStart = (): void => {
      this.controller.beginComposition();
      const head = this.controller.selection.head;
      this.compositionRange = { from: head, to: head };
    };

    const onCompositionEnd = (): void => {
      this.compositionRange = undefined;
      this.controller.endComposition();
      this.renderAndSync(true);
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
      this.renderAndSync(false);
    };
    const onBlur = (): void => {
      this.focused = false;
      this.dragging = false;
      this.renderAndSync(false);
    };
    const onScroll = (): void => {
      this.renderAndSync(false);
    };
    const onMouseDown = (event: MouseEvent): void => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      this.host.focus();
      const offset = this.renderer.hitTestPointToOffset(
        this.controller.text,
        event.clientX,
        event.clientY,
      );
      this.dragging = true;
      this.dragAnchorOffset = event.shiftKey ? this.controller.selection.anchor : offset;
      this.controller.setSelection(createSelection(this.dragAnchorOffset, offset));
      this.renderAndSync(true);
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
      this.renderAndSync(true);
    };
    const onMouseUp = (): void => {
      this.dragging = false;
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
        this.renderAndSync(true);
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
      this.renderAndSync(true);
    };
    const onPaste = (event: ClipboardEvent): void => {
      const pasted = event.clipboardData?.getData("text/plain");
      if (pasted === undefined) {
        return;
      }
      event.preventDefault();
      this.controller.replaceSelection(pasted);
      this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head);
      this.renderAndSync(true);
    };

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
      this.renderAndSync(true);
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
    this.renderAndSync(true);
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

  private renderAndSync(forceEditContextSync: boolean): void {
    const visible = this.renderer.render({
      text: this.controller.text,
      selection: this.controller.selection,
      compositionRange: this.compositionRange,
      focused: this.focused,
    });
    this.syncEditContext(forceEditContextSync);
    this.options.onSelectionChange?.(this.controller.selection);
    const snapshot = this.controller.buildViewportSnapshot(
      visible.firstVisibleLine,
      visible.lastVisibleLine,
    );
    this.options.onViewportChange?.(snapshot);
  }
}

export type { OutboundLocalEdit };
