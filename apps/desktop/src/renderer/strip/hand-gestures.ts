import type { DocumentUri } from "@irudd-text/core";
import type { DeskWindow } from "../app/desk-window.ts";
import type { HandPoint } from "./sheet-in-hand.ts";

const DRAG_STARTS_AFTER = 5;
const RIGHT_BUTTON_HELD = 2;
const MENU_STAYS_AWAY_MS = 1_500;
const NEW_SHEET_GRABBED_AT = { x: 0.5, y: 0.1 };

function pointOnStrip(event: PointerEvent): HandPoint {
  const strip = document.querySelector("[data-strip]")?.getBoundingClientRect();
  const { left = 0, top = 0 } = strip ?? {};
  return {
    x: event.clientX - left,
    y: event.clientY - top,
    atMs: event.timeStamp,
    isOverList: left > 0 && event.clientX < left,
  };
}

function keepMenuAway(): void {
  const refuse = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("contextmenu", refuse, true);
  setTimeout(() => window.removeEventListener("contextmenu", refuse, true), MENU_STAYS_AWAY_MS);
}

export function pickUpSheet(
  desk: DeskWindow,
  uri: DocumentUri,
  event: PointerEvent,
  grabbedAt = NEW_SHEET_GRABBED_AT,
): void {
  desk.pickUp(uri, pointOnStrip(event), grabbedAt);
}

export function carrySheet(desk: DeskWindow, event: PointerEvent): void {
  if ((event.buttons & RIGHT_BUTTON_HELD) === 0) {
    desk.stage.aim(pointOnStrip(event));
  } else if (desk.stage.putBack()) {
    keepMenuAway();
  }
}

export function dragFromList(desk: DeskWindow, uri: DocumentUri, start: PointerEvent): void {
  let isDragging = false;
  const move = (event: PointerEvent): void => {
    const travelled = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY);
    if (event.pointerId !== start.pointerId || (!isDragging && travelled < DRAG_STARTS_AFTER)) {
      return;
    }
    if (!isDragging) {
      isDragging = true;
      pickUpSheet(desk, uri, event);
    }
    carrySheet(desk, event);
  };
  const stopListening = (): void => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", cancel);
  };
  const end = (event: PointerEvent): void => {
    if (event.pointerId !== start.pointerId) {
      return;
    }
    stopListening();
    if (isDragging) {
      ignoreNextClick();
      desk.drop();
    }
  };
  const cancel = (): void => {
    stopListening();
    desk.stage.putBack();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", cancel);
}

function ignoreNextClick(): void {
  const ignore = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", ignore, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", ignore, true), 0);
}
