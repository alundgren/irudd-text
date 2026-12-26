import { createSelection } from "@irudd-text/core";
import {
  computeEditWindow,
  selectionFitsInWindow,
  shouldRecenterWindow,
  toDocumentOffset,
  toWindowOffset,
  type EditContextWindow,
} from "../edit-window.ts";
import type { EditorController } from "../editor-controller.ts";
import type { PooledLineRenderer } from "../viewport/line-pool.ts";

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

export interface CompositionRange {
  readonly from: number;
  readonly to: number;
}

const BOUNDS_SYNC_DEBOUNCE_MS = 50;

export interface EditContextBindingOptions {
  readonly host: HTMLElement;
  readonly boundsHost?: HTMLElement | undefined;
  readonly controller: EditorController;
  readonly renderer: PooledLineRenderer;
  readonly defaultLineHeight: number;
  readonly onCompositionChange: (range: CompositionRange | undefined) => void;
  readonly onSyncNeeded: (
    forceEditContextSync: boolean,
    reportViewportNow: boolean,
    deferBoundsUpdate?: boolean,
  ) => void;
}

function sameRect(left: DOMRect | undefined, right: DOMRect): boolean {
  return (
    left !== undefined &&
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

export class EditContextBinding {
  private readonly host: EditContextHostElement;
  private readonly boundsHost: HTMLElement;
  private readonly controller: EditorController;
  private readonly renderer: PooledLineRenderer;
  private readonly defaultLineHeight: number;
  private readonly onCompositionChange: (range: CompositionRange | undefined) => void;
  private readonly onSyncNeeded: (
    forceEditContextSync: boolean,
    reportViewportNow: boolean,
    deferBoundsUpdate?: boolean,
  ) => void;
  private readonly editContext: EditContextLike | undefined;
  private editWindow: EditContextWindow;
  private lastControlBounds: DOMRect | undefined;
  private lastSelectionBounds: DOMRect | undefined;
  private boundsSyncTimer: ReturnType<typeof setTimeout> | undefined;
  private cleanupListeners: (() => void) | undefined;

  constructor(options: EditContextBindingOptions) {
    this.host = options.host as EditContextHostElement;
    this.boundsHost = options.boundsHost ?? options.host;
    this.controller = options.controller;
    this.renderer = options.renderer;
    this.defaultLineHeight = options.defaultLineHeight;
    this.onCompositionChange = options.onCompositionChange;
    this.onSyncNeeded = options.onSyncNeeded;
    this.editWindow = computeEditWindow(this.controller.text, this.controller.selection);

    const EditContextGlobal = (globalThis as { readonly EditContext?: EditContextCtor })
      .EditContext;
    if (!EditContextGlobal) {
      return;
    }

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
    this.cleanupListeners = this.bindListeners(this.editContext);
    if (wasFocused) {
      this.host.focus({ preventScroll: true });
    }
  }

  get window(): EditContextWindow {
    return this.editWindow;
  }

  sync(forceTextSync: boolean, deferBoundsUpdate = false): void {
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
    if (deferBoundsUpdate) {
      this.scheduleBoundsSync();
      return;
    }
    this.clearBoundsSyncTimer();
    this.syncBounds();
  }

  private scheduleBoundsSync(): void {
    this.clearBoundsSyncTimer();
    this.boundsSyncTimer = setTimeout(() => {
      this.boundsSyncTimer = undefined;
      if (!this.controller.isComposing) {
        this.syncBounds();
      }
    }, BOUNDS_SYNC_DEBOUNCE_MS);
  }

  private clearBoundsSyncTimer(): void {
    if (this.boundsSyncTimer !== undefined) {
      clearTimeout(this.boundsSyncTimer);
      this.boundsSyncTimer = undefined;
    }
  }

  private syncBounds(): void {
    if (
      !this.editContext ||
      (typeof document !== "undefined" && document.activeElement !== this.host)
    ) {
      return;
    }
    const controlBounds = this.boundsHost.getBoundingClientRect();
    if (!sameRect(this.lastControlBounds, controlBounds)) {
      this.lastControlBounds = controlBounds;
      this.editContext.updateControlBounds(controlBounds);
    }
    const caretRect = this.renderer.measureCaretClientRect(
      this.controller.text,
      this.controller.selection.head,
      controlBounds,
    );
    if (caretRect && !sameRect(this.lastSelectionBounds, caretRect)) {
      this.lastSelectionBounds = caretRect;
      this.editContext.updateSelectionBounds(caretRect);
    }
  }

  destroy(): void {
    this.clearBoundsSyncTimer();
    this.cleanupListeners?.();
    this.cleanupListeners = undefined;
    if (this.controller.isComposing) {
      this.onCompositionChange(undefined);
      this.controller.endComposition();
    }
    if (this.editContext) {
      this.host.editContext = null;
    }
  }

  private bindListeners(editContext: EditContextLike): () => void {
    const onTextUpdate = (rawEvent: Event): void => {
      const event = rawEvent as TextUpdateEventLike;
      const normalizedText = event.text.replace(/\r\n/g, "\n");
      let docFrom = toDocumentOffset(event.updateRangeStart, this.editWindow);
      let docTo = toDocumentOffset(event.updateRangeEnd, this.editWindow);
      let nextStartOffset = this.editWindow.startOffset;

      const currentSelection = this.controller.selection;
      if (!selectionFitsInWindow(currentSelection, this.editWindow)) {
        const fullFrom = Math.min(currentSelection.anchor, currentSelection.head);
        const fullTo = Math.max(currentSelection.anchor, currentSelection.head);
        const clampedFrom = toDocumentOffset(
          toWindowOffset(fullFrom, this.editWindow),
          this.editWindow,
        );
        const clampedTo = toDocumentOffset(
          toWindowOffset(fullTo, this.editWindow),
          this.editWindow,
        );
        if (docFrom === clampedFrom && docTo === clampedTo) {
          nextStartOffset -= docFrom - fullFrom;
          docFrom = fullFrom;
          docTo = fullTo;
        }
      }

      const nextWindowText =
        this.editWindow.text.slice(0, event.updateRangeStart) +
        normalizedText +
        this.editWindow.text.slice(event.updateRangeEnd);
      const nextEndOffset = nextStartOffset + nextWindowText.length;
      const tentativeWindow: EditContextWindow = {
        ...this.editWindow,
        startOffset: nextStartOffset,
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
        this.onSyncNeeded(true, false);
        return;
      }

      const startLine = this.controller.text.lineAt(
        Math.min(this.controller.text.length, nextStartOffset),
      ).number;
      const endLine = this.controller.text.lineAt(
        Math.min(this.controller.text.length, nextEndOffset),
      ).number;
      this.editWindow = {
        ...tentativeWindow,
        startLine,
        endLine,
      };
      if (this.controller.isComposing) {
        this.onCompositionChange({
          from: docFrom,
          to: docFrom + normalizedText.length,
        });
      }
      this.renderer.ensureOffsetVisible(this.controller.text, this.controller.selection.head);
      this.onSyncNeeded(false, false, !this.controller.isComposing);
    };

    const onCompositionStart = (): void => {
      this.clearBoundsSyncTimer();
      this.syncBounds();
      this.controller.beginComposition();
      const head = this.controller.selection.head;
      this.onCompositionChange({ from: head, to: head });
    };

    const onCompositionEnd = (): void => {
      this.onCompositionChange(undefined);
      this.controller.endComposition();
      this.onSyncNeeded(true, true);
    };

    const onCharacterBoundsUpdate = (rawEvent: Event): void => {
      const event = rawEvent as CharacterBoundsUpdateEventLike;
      const bounds: DOMRect[] = [];
      for (let index = event.rangeStart; index < event.rangeEnd; index++) {
        const docOffset = toDocumentOffset(index, this.editWindow);
        const rect = this.renderer.measureOffsetRect(this.controller.text, docOffset);
        bounds.push(rect ?? new DOMRect(0, 0, 0, this.defaultLineHeight));
      }
      editContext.updateCharacterBounds(event.rangeStart, bounds);
    };

    editContext.addEventListener("textupdate", onTextUpdate);
    editContext.addEventListener("compositionstart", onCompositionStart);
    editContext.addEventListener("compositionend", onCompositionEnd);
    editContext.addEventListener("characterboundsupdate", onCharacterBoundsUpdate);

    return () => {
      editContext.removeEventListener("textupdate", onTextUpdate);
      editContext.removeEventListener("compositionstart", onCompositionStart);
      editContext.removeEventListener("compositionend", onCompositionEnd);
      editContext.removeEventListener("characterboundsupdate", onCharacterBoundsUpdate);
    };
  }
}
