export const LINE_SCROLL_PIXELS = 30;
const WHEEL_STEPS_WITHIN_MS = 450;
const SWIPE_GOES_ON_WITHIN_MS = 260;
const TICKS_PER_WHEEL_STEP = 120;
const TOUCHPAD_TICKS_PER_PIXEL = 3;

export type WheelStep = Pick<WheelEvent, "deltaMode" | "deltaX" | "deltaY"> & {
  readonly wheelDeltaX?: number;
  readonly wheelDeltaY?: number;
};

export function isMouseWheelStep(event: WheelStep): boolean {
  if (event.deltaMode !== 0) {
    return true;
  }
  const isAcross = Math.abs(event.deltaX) > Math.abs(event.deltaY);
  const pixels = isAcross ? event.deltaX : event.deltaY;
  const ticks = (isAcross ? event.wheelDeltaX : event.wheelDeltaY) ?? 0;
  const isTouchpadRatio = ticks === -TOUCHPAD_TICKS_PER_PIXEL * pixels;
  return ticks !== 0 && ticks % TICKS_PER_WHEEL_STEP === 0 && !isTouchpadRatio;
}

export function msUntilOver(event: WheelStep): number {
  return isMouseWheelStep(event) ? WHEEL_STEPS_WITHIN_MS : SWIPE_GOES_ON_WITHIN_MS;
}

export function downBy({ deltaMode, deltaY }: WheelStep): number {
  return deltaMode === 0 ? deltaY : deltaY * LINE_SCROLL_PIXELS;
}
