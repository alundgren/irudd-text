import type { EditorController } from "../editor-controller.ts";
import { farKeyFor } from "./far-keys.ts";

const PAGE_SCROLL_LINES = 20;

export interface SurfaceKeyboardCallbacks {
  readonly controller: EditorController;
  readonly onRenderAndSync: (forceEditContextSync: boolean, reportViewportNow: boolean) => void;
  readonly onEnsureCaretVisible: () => void;
}

const IS_MAC = navigator.platform.toLowerCase().includes("mac");

function isPrimaryModifier(event: KeyboardEvent): boolean {
  return IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

function isAltGrChord(event: KeyboardEvent): boolean {
  return event.getModifierState("AltGraph") || (event.ctrlKey && event.altKey);
}

function jumpOrDeleteFar(event: KeyboardEvent, callbacks: SurfaceKeyboardCallbacks): boolean {
  const { controller } = callbacks;
  const farKey = farKeyFor(event, IS_MAC);
  if (!farKey) {
    return false;
  }
  event.preventDefault();
  const target = farKey.goesTo(controller.text, controller.selection.head);
  if (farKey.deletes) {
    controller.deleteTo(target);
  } else {
    controller.moveCaretTo(target, event.shiftKey);
  }
  callbacks.onEnsureCaretVisible();
  callbacks.onRenderAndSync(true, false);
  return true;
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
  if (jumpOrDeleteFar(event, callbacks) || isAltGrChord(event) || isPrimaryModifier(event)) {
    return;
  }
  handleNavigationOrEditKey(event, callbacks);
}
