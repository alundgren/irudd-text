import type { DocumentUri } from "@irudd-text/core";
import type { DeskWindow } from "../app/desk-window.ts";
import { carrySheet, pickUpSheet } from "./hand-gestures.ts";
import { LINE_SCROLL_PIXELS, msUntilOver } from "./wheel-steps.ts";

const DRAG_STARTS_AFTER = 4;
const DRAG_STARTS_ON_BUTTON_AFTER = 24;
const LEFT_BUTTON = 0;
const MIDDLE_BUTTON = 1;
const CONTROLS = "button, input, textarea, [role='radiogroup'], [role='menu']";
const PARTS_ON_CARD = "[data-parts-on-card]";

type Held = "sheet" | "middle" | "page";

interface Press {
  readonly held: Held;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly dragsAfter: number;
  readonly sheetUri: DocumentUri | undefined;
  lastX: number;
  lastY: number;
  isDragging: boolean;
}

function sheetUriAt(target: Element): DocumentUri | undefined {
  const sheet = target.closest<HTMLElement>("[data-sheet]");
  return sheet?.dataset["sheet"] as DocumentUri | undefined;
}

interface Turn {
  readonly across: number;
  readonly down: number;
  readonly isAcross: boolean;
}

function turnOf(event: WheelEvent): Turn {
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : LINE_SCROLL_PIXELS;
  const isMoreAcross = Math.abs(event.deltaX) > Math.abs(event.deltaY);
  return {
    across: isMoreAcross ? event.deltaX * unit : 0,
    down: isMoreAcross ? 0 : event.deltaY * unit,
    isAcross: event.shiftKey || isMoreAcross,
  };
}

function scrollCloseUp(desk: DeskWindow, across: number, down: number): void {
  const { closeUp } = desk.stage.view.get();
  const page = closeUp && desk.panes.at(closeUp.uri, "page");
  if (page) {
    const left = desk.stage.moveCloseUp(across, down);
    page.scrollTo(page.scrollTop() + left.y / closeUp.zoom);
  }
}

export function bindDeskGestures(viewport: HTMLElement, desk: DeskWindow): () => void {
  const { stage } = desk;
  let press: Press | undefined;
  let justDragged = false;
  let swipe: { readonly uri: DocumentUri | undefined; readonly lastAt: number } = {
    uri: undefined,
    lastAt: -Infinity,
  };

  const pressStarts = (event: PointerEvent): Held | undefined => {
    const target = event.target as Element;
    if (stage.view.get().closeUp) {
      const isOnPicture = event.button === LEFT_BUTTON && target.closest("[data-grab]") !== null;
      return isOnPicture || event.button === MIDDLE_BUTTON ? "page" : undefined;
    }
    const isOnSheet = target.closest("[data-over-desk]") === null && sheetUriAt(target);
    if (event.button !== LEFT_BUTTON || !isOnSheet) {
      return undefined;
    }
    if (target.closest("[data-sheet-edge]")) {
      return "middle";
    }
    if (target.closest(CONTROLS) && !target.closest(PARTS_ON_CARD)) {
      return undefined;
    }
    return stage.isStashOpen || target.closest("[data-sheet-handle]") ? "sheet" : undefined;
  };

  const onPointerDown = (event: PointerEvent): void => {
    justDragged = false;
    const kind = pressStarts(event);
    if (press || kind === undefined) {
      return;
    }
    const target = event.target as Element;
    press = {
      held: kind,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragsAfter: target.closest(PARTS_ON_CARD) ? DRAG_STARTS_ON_BUTTON_AFTER : DRAG_STARTS_AFTER,
      sheetUri: kind === "page" ? undefined : sheetUriAt(target),
      lastX: event.clientX,
      lastY: event.clientY,
      isDragging: false,
    };
    if (kind !== "sheet") {
      event.preventDefault();
    }
  };

  const startDragging = (press: Press, event: PointerEvent): void => {
    const { held, pointerId, sheetUri, startX, startY } = press;
    viewport.setPointerCapture(pointerId);
    if (held !== "sheet") {
      viewport.dataset["dragging"] = held;
    }
    if (sheetUri === undefined) {
      return;
    }
    if (held === "middle") {
      stage.startSharing(startX);
      return;
    }
    const bounds = viewport
      .querySelector(`[data-sheet="${CSS.escape(sheetUri)}"]`)
      ?.getBoundingClientRect();
    const partOf = (at: number, from = 0, size = 1): number =>
      Math.max(0, Math.min(1, (at - from) / size));
    pickUpSheet(desk, sheetUri, event, {
      x: partOf(startX, bounds?.left, bounds?.width),
      y: partOf(startY, bounds?.top, bounds?.height),
    });
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!press || event.pointerId !== press.pointerId) {
      return;
    }
    const travelled = Math.hypot(event.clientX - press.startX, event.clientY - press.startY);
    if (!press.isDragging && travelled < press.dragsAfter) {
      return;
    }
    if (!press.isDragging) {
      press.isDragging = true;
      startDragging(press, event);
    }
    if (press.held === "middle") {
      stage.shareTo(event.clientX);
    } else if (press.held === "page") {
      scrollCloseUp(desk, press.lastX - event.clientX, press.lastY - event.clientY);
    } else {
      carrySheet(desk, event);
    }
    press.lastX = event.clientX;
    press.lastY = event.clientY;
  };

  const onPointerEnd = (event: PointerEvent): void => {
    if (!press || event.pointerId !== press.pointerId) {
      return;
    }
    const { held, isDragging } = press;
    press = undefined;
    delete viewport.dataset["dragging"];
    justDragged = isDragging;
    if (isDragging && held === "middle") {
      stage.stopSharing();
    } else if (isDragging && held === "sheet") {
      if (event.type === "pointercancel") {
        stage.putBack();
      } else {
        desk.drop();
      }
    }
  };

  const onClick = (event: MouseEvent): void => {
    if (justDragged) {
      justDragged = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const target = event.target as Element;
    const isOnControl = target.closest(`${CONTROLS}, [data-over-desk]`) !== null;
    const uri = sheetUriAt(target);
    const isFirstClick = event.detail <= 1;
    if (stage.isStashOpen && !isOnControl && isFirstClick && uri !== undefined) {
      desk.takeDown(uri);
    }
  };

  const onDoubleClick = (event: MouseEvent): void => {
    const target = event.target as Element;
    const uri = target.closest("[data-sheet-handle]") ? sheetUriAt(target) : undefined;
    const isOnControl = target.closest(CONTROLS) !== null;
    if (uri !== undefined && !isOnControl && stage.isReadable(uri)) {
      desk.stashBy("double_click", uri);
    }
  };

  const pinch = (event: WheelEvent, pixels: number): void => {
    if (stage.view.get().closeUp) {
      stage.pinchCloseUp(pixels, event.clientX, event.clientY);
    } else {
      desk.pinch(pixels, event.timeStamp, sheetUriAt(event.target as Element));
    }
  };

  const pullStartsOn = (event: WheelEvent, { isAcross }: Turn): DocumentUri | undefined => {
    const target = event.target as Element;
    const { stashGesture } = desk.state.get().settings;
    const isOnTopEdge = target.closest("[data-sheet-handle]") !== null;
    const isMeant =
      (stashGesture === "swipe_anywhere" && event.altKey) ||
      (stashGesture === "swipe_top_edge" && isOnTopEdge && !isAcross);
    const uri = isMeant ? sheetUriAt(target) : undefined;
    return uri !== undefined && stage.isReadable(uri) ? uri : undefined;
  };

  const pullsUp = (event: WheelEvent, turn: Turn): boolean => {
    const isSameSwipe = event.timeStamp - swipe.lastAt <= msUntilOver(event);
    const uri = isSameSwipe ? swipe.uri : pullStartsOn(event, turn);
    swipe = { uri, lastAt: event.timeStamp };
    if (uri === undefined) {
      return false;
    }
    stage.pullUp(uri, event, event.timeStamp);
    return true;
  };

  const moves = (event: WheelEvent, turn: Turn): boolean => {
    const { across, down, isAcross } = turn;
    const distance = across === 0 ? down : across;
    if (stage.view.get().closeUp) {
      const [x, y] = isAcross ? [distance, 0] : [0, down];
      const left = stage.moveCloseUp(x, y);
      return left.x !== x || left.y !== y;
    }
    if (pullsUp(event, turn)) {
      return true;
    }
    if (stage.isStashOpen) {
      stage.scrollStash(distance);
      return true;
    }
    return false;
  };

  const onWheel = (event: WheelEvent): void => {
    if (event.defaultPrevented || (event.target as Element).closest("[data-over-desk]")) {
      return;
    }
    const turn = turnOf(event);
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      pinch(event, turn.down || turn.across);
    } else if (moves(event, turn)) {
      event.preventDefault();
    }
  };

  viewport.addEventListener("pointerdown", onPointerDown);
  viewport.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerEnd);
  window.addEventListener("pointercancel", onPointerEnd);
  viewport.addEventListener("click", onClick, true);
  viewport.addEventListener("dblclick", onDoubleClick);
  viewport.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    viewport.removeEventListener("pointerdown", onPointerDown);
    viewport.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerEnd);
    window.removeEventListener("pointercancel", onPointerEnd);
    viewport.removeEventListener("click", onClick, true);
    viewport.removeEventListener("dblclick", onDoubleClick);
    viewport.removeEventListener("wheel", onWheel);
  };
}
