const NEW_PINCH_AFTER_MS = 200;
const PINCH_NEEDED = 50;
const FINE_STEP = 40;
const FINE_WEIGHT = 4;

export type PinchDirection = "in" | "out";

export class Pinch {
  private sum = 0;
  private lastAt = -Infinity;
  private isDone = false;

  turn(pixels: number, atMs: number): PinchDirection | undefined {
    if (atMs - this.lastAt > NEW_PINCH_AFTER_MS) {
      this.sum = 0;
      this.isDone = false;
    }
    this.lastAt = atMs;
    this.sum += pixels * (Math.abs(pixels) < FINE_STEP ? FINE_WEIGHT : 1);
    if (this.isDone || Math.abs(this.sum) < PINCH_NEEDED) {
      return undefined;
    }
    this.isDone = true;
    return this.sum > 0 ? "out" : "in";
  }
}
