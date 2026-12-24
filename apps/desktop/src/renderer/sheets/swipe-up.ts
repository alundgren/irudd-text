import { downBy, isMouseWheelStep, msUntilOver, type WheelStep } from "./wheel-steps.ts";

const FAR_ENOUGH = 160;

export type SwipeStep = "pulled" | "far enough" | "after it";

export class SwipeUp {
  pulled = 0;
  private lastAt = -Infinity;
  private isDone = false;
  private isMouseWheel = true;

  turn(step: WheelStep, atMs: number): SwipeStep {
    if (atMs - this.lastAt > msUntilOver(step)) {
      this.pulled = 0;
      this.isDone = false;
      this.isMouseWheel = true;
    }
    this.lastAt = atMs;
    if (this.isDone) {
      return "after it";
    }
    this.isMouseWheel &&= isMouseWheelStep(step);
    this.pulled = Math.max(0, this.pulled + downBy(step) * (this.isMouseWheel ? -1 : 1));
    if (this.pulled < FAR_ENOUGH) {
      return "pulled";
    }
    this.isDone = true;
    return "far enough";
  }
}
