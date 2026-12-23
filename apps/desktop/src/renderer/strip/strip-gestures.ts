import type { DocumentUri } from "@irudd-text/core";
import type { DeskWindow } from "../app/desk-window.ts";
import type { Stage } from "./stage.ts";

const DRAG_STARTS_AFTER = 4;
const LINE_SCROLL_PIXELS = 30;
const FINE_WHEEL_PIXELS = 40;
const FINE_ZOOM_PER_PIXEL = 0.011;
const COARSE_ZOOM_PER_PIXEL = 0.0024;
const MOST_WHEEL_PIXELS = 160;
const BARELY_SHOWN = 90;
const STILL_BEFORE_LETTING_GO_MS = 90;
const TICKS_PER_WHEEL_STEP = 120;
const TOUCHPAD_TICKS_PER_PIXEL = 3;
const LEFT_BUTTON = 0;
const MIDDLE_BUTTON = 1;

type Held = "sheet" | "desk" | "edge";

interface Press {
  readonly held: Held;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly sheetUri: DocumentUri | undefined;
  lastX: number;
  lastY: number;
  lastAt: number;
  isDragging: boolean;
}

function sheetUriAt(target: Element): DocumentUri | undefined {
  const sheet = target.closest<HTMLElement>("[data-sheet]");
  return sheet?.dataset["sheet"] as DocumentUri | undefined;
}

function canScrollSideways(target: Element, distance: number): boolean {
  const scroller = target.closest<HTMLElement>("[data-scrolls]");
  if (!scroller) {
    return false;
  }
  const room = scroller.scrollWidth - scroller.clientWidth;
  return distance > 0 ? scroller.scrollLeft < room - 1 : scroller.scrollLeft > 0;
}

export function isMouseWheelStep(
  event: Pick<WheelEvent, "deltaMode" | "deltaX" | "deltaY"> & {
    readonly wheelDeltaX?: number;
    readonly wheelDeltaY?: number;
  },
): boolean {
  if (event.deltaMode !== 0) {
    return true;
  }
  const isAcross = Math.abs(event.deltaX) > Math.abs(event.deltaY);
  const pixels = isAcross ? event.deltaX : event.deltaY;
  const ticks = (isAcross ? event.wheelDeltaX : event.wheelDeltaY) ?? 0;
  const isTouchpadRatio = ticks === -TOUCHPAD_TICKS_PER_PIXEL * pixels;
  return ticks !== 0 && ticks % TICKS_PER_WHEEL_STEP === 0 && !isTouchpadRatio;
}

export function zoomByWheel(
  stage: Stage,
  pixels: number,
  at: { readonly x: number; readonly y: number },
): void {
  const isFine = Math.abs(pixels) < FINE_WHEEL_PIXELS;
  const turned = Math.max(-MOST_WHEEL_PIXELS, Math.min(MOST_WHEEL_PIXELS, pixels));
  const perPixel = isFine ? FINE_ZOOM_PER_PIXEL : COARSE_ZOOM_PER_PIXEL;
  stage.zoomBy(Math.exp(-turned * perPixel), at.x, at.y, isFine);
}

export function bindStripGestures(viewport: HTMLElement, desk: DeskWindow): () => void {
  const { stage } = desk;
  let press: Press | undefined;
  let justDragged = false;

  const pressStarts = (event: PointerEvent): Held | undefined => {
    const target = event.target as Element;
    if (event.button === MIDDLE_BUTTON) {
      return "desk";
    }
    if (event.button !== LEFT_BUTTON || target.closest("[data-over-desk]")) {
      return undefined;
    }
    if (target.closest("[data-sheet-edge]")) {
      return "edge";
    }
    if (sheetUriAt(target) === undefined) {
      return "desk";
    }
    const isOnControl = target.closest("button, input, textarea, [role='radiogroup']") !== null;
    if (stage.view.get().isFar) {
      return "sheet";
    }
    return target.closest("[data-sheet-handle]") && !isOnControl ? "sheet" : undefined;
  };

  const onPointerDown = (event: PointerEvent): void => {
    justDragged = false;
    const kind = pressStarts(event);
    if (press || kind === undefined) {
      return;
    }
    press = {
      held: kind,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      sheetUri: kind === "desk" ? undefined : sheetUriAt(event.target as Element),
      lastX: event.clientX,
      lastY: event.clientY,
      lastAt: event.timeStamp,
      isDragging: false,
    };
    if (kind !== "sheet") {
      event.preventDefault();
    }
    if (kind === "desk") {
      stage.hold();
    }
  };

  const startDragging = ({ held, pointerId, sheetUri, startX }: Press): void => {
    viewport.setPointerCapture(pointerId);
    viewport.dataset["dragging"] = held;
    if (sheetUri === undefined) {
      return;
    }
    desk.activateSheet(sheetUri);
    if (held === "edge") {
      stage.startWidening(sheetUri, startX);
    } else {
      stage.liftSheet(sheetUri, startX);
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!press || event.pointerId !== press.pointerId) {
      return;
    }
    const travelled = Math.hypot(event.clientX - press.startX, event.clientY - press.startY);
    if (!press.isDragging && travelled < DRAG_STARTS_AFTER) {
      return;
    }
    if (!press.isDragging) {
      press.isDragging = true;
      startDragging(press);
    }
    if (press.held === "edge") {
      stage.widenTo(event.clientX);
    } else if (press.held === "desk") {
      const seconds = (event.timeStamp - press.lastAt) / 1_000;
      stage.dragDesk(event.clientX - press.lastX, event.clientY - press.lastY, seconds);
    } else {
      stage.carrySheet(event.clientX);
    }
    press.lastX = event.clientX;
    press.lastY = event.clientY;
    press.lastAt = event.timeStamp;
  };

  const onPointerEnd = (event: PointerEvent): void => {
    if (!press || event.pointerId !== press.pointerId) {
      return;
    }
    const { held, isDragging, lastAt } = press;
    press = undefined;
    delete viewport.dataset["dragging"];
    justDragged = isDragging;
    if (held === "desk") {
      stage.letGo(isDragging && event.timeStamp - lastAt < STILL_BEFORE_LETTING_GO_MS);
    } else if (isDragging && held === "edge") {
      stage.stopWidening();
    } else if (isDragging) {
      stage.dropSheet();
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
    const uri = target.closest("[data-over-desk]") ? undefined : sheetUriAt(target);
    if (uri === undefined || target.closest("button") !== null) {
      return;
    }
    if (stage.view.get().isFar) {
      desk.activateSheet(uri);
      stage.showUpClose(uri, event.clientX, event.clientY);
      desk.focusText(uri);
    } else if (stage.shownWidthOf(uri) < BARELY_SHOWN) {
      stage.show(uri);
    }
  };

  const onWheel = (event: WheelEvent): void => {
    const target = event.target as Element;
    if (target.closest("[data-over-desk]")) {
      return;
    }
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : LINE_SCROLL_PIXELS;
    const down = event.deltaY * unit;
    const across = event.deltaX * unit;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      zoomByWheel(stage, down || across, { x: event.clientX, y: event.clientY });
      return;
    }
    const isAcross = event.shiftKey || Math.abs(across) > Math.abs(down);
    const isOverPage = !stage.view.get().isFar && target.closest("[data-pane]");
    if (isOverPage && !isAcross) {
      return;
    }
    const distance = Math.abs(across) > Math.abs(down) ? across : down;
    if (isOverPage && canScrollSideways(target, distance)) {
      return;
    }
    event.preventDefault();
    stage.scrollSideways(distance, event.timeStamp, isMouseWheelStep(event));
  };

  viewport.addEventListener("pointerdown", onPointerDown);
  viewport.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerEnd);
  window.addEventListener("pointercancel", onPointerEnd);
  viewport.addEventListener("click", onClick, true);
  viewport.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    viewport.removeEventListener("pointerdown", onPointerDown);
    viewport.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerEnd);
    window.removeEventListener("pointercancel", onPointerEnd);
    viewport.removeEventListener("click", onClick, true);
    viewport.removeEventListener("wheel", onWheel);
  };
}
