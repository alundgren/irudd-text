import { createSelection } from "@irudd-text/core";
import type { EditorController } from "../editor-controller.service.ts";

const PAGE_SCROLL_LINES = 20;

export interface SurfaceKeyboardCallbacks {
  readonly controller: EditorController;
  readonly onSaveRequest?: (() => void) | undefined;
  readonly onUndoRequest?: (() => void) | undefined;
  readonly onRedoRequest?: (() => void) | undefined;
  readonly onRevealSelection: () => void;
  readonly onRenderAndSync: (forceEditContextSync: boolean, reportViewportNow: boolean) => void;
  readonly onEnsureCaretVisible: () => void;
}

function isPrimaryModifier(event: KeyboardEvent): boolean {
  const isMac = navigator.platform.toLowerCase().includes("mac");
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

function isAltGrChord(event: KeyboardEvent): boolean {
  return event.getModifierState("AltGraph") || (event.ctrlKey && event.altKey);
}

function handleShortcutKey(event: KeyboardEvent, callbacks: SurfaceKeyboardCallbacks): void {
  const { controller } = callbacks;
  const key = event.key.toLowerCase();
  if (key === "s") {
    event.preventDefault();
    callbacks.onSaveRequest?.();
    return;
  }
  if (key === "z" && !event.shiftKey) {
    event.preventDefault();
    callbacks.onUndoRequest?.();
    return;
  }
  if ((key === "z" && event.shiftKey) || key === "y") {
    event.preventDefault();
    callbacks.onRedoRequest?.();
    return;
  }
  if (key === "a") {
    event.preventDefault();
    controller.selectAll();
    callbacks.onRenderAndSync(false, true);
    return;
  }
  if (key === "home") {
    event.preventDefault();
    const anchor = event.shiftKey ? controller.selection.anchor : 0;
    controller.setSelection(createSelection(anchor, 0));
    callbacks.onRevealSelection();
    return;
  }
  if (key === "end") {
    event.preventDefault();
    const end = controller.text.length;
    const anchor = event.shiftKey ? controller.selection.anchor : end;
    controller.setSelection(createSelection(anchor, end));
    callbacks.onRevealSelection();
  }
}

function handleNavigationOrEditKey(
  event: KeyboardEvent,
  callbacks: SurfaceKeyboardCallbacks,
): void {
  const { controller } = callbacks;
  const shift = event.shiftKey;
  switch (event.key) {
    case "ArrowLeft":
      event.preventDefault();
      controller.moveCaretHorizontal(-1, shift);
      break;
    case "ArrowRight":
      event.preventDefault();
      controller.moveCaretHorizontal(1, shift);
      break;
    case "ArrowUp":
      event.preventDefault();
      controller.moveCaretVertical(-1, shift);
      break;
    case "ArrowDown":
      event.preventDefault();
      controller.moveCaretVertical(1, shift);
      break;
    case "Home":
      event.preventDefault();
      controller.moveCaretLineBoundary("start", shift);
      break;
    case "End":
      event.preventDefault();
      controller.moveCaretLineBoundary("end", shift);
      break;
    case "PageUp":
      event.preventDefault();
      controller.moveCaretVertical(-PAGE_SCROLL_LINES, shift);
      break;
    case "PageDown":
      event.preventDefault();
      controller.moveCaretVertical(PAGE_SCROLL_LINES, shift);
      break;
    case "Enter":
      event.preventDefault();
      controller.replaceSelection("\n");
      break;
    case "Tab":
      if (shift) {
        return;
      }
      event.preventDefault();
      controller.replaceSelection("  ");
      break;
    case "Backspace":
      event.preventDefault();
      controller.deleteBackward();
      break;
    case "Delete":
      event.preventDefault();
      controller.deleteForward();
      break;
    default:
      return;
  }
  callbacks.onEnsureCaretVisible();
  callbacks.onRenderAndSync(true, false);
}

export function handleSurfaceKeyDown(
  event: KeyboardEvent,
  callbacks: SurfaceKeyboardCallbacks,
): void {
  if (callbacks.controller.isComposing || event.isComposing || event.keyCode === 229) {
    return;
  }
  if (isAltGrChord(event)) {
    return;
  }
  if (isPrimaryModifier(event)) {
    handleShortcutKey(event, callbacks);
    return;
  }
  handleNavigationOrEditKey(event, callbacks);
}
