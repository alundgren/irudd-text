const NEW_TURN_AFTER_MS = 120;
const REST_AFTER_MS = 110;
const SLOW_STEP = 8;
const SLOW_REACH = 20;
const TRAVEL_BEFORE_CATCH = 40;
const BREAKS_FREE = 36;

export interface SidewaysWheelOptions {
  readonly move: (distance: number, isFine: boolean) => void;
  readonly catchRest: (direction: number, reach?: number) => boolean;
}

export class SidewaysWheel {
  private readonly options: SidewaysWheelOptions;
  private lastAt = 0;
  private lastSize = Infinity;
  private travelled = 0;
  private pushed: number | undefined;
  private restTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SidewaysWheelOptions) {
    this.options = options;
  }

  turn(distance: number, atMs: number, isWheelStep: boolean): void {
    const size = Math.abs(distance);
    if (atMs - this.lastAt > NEW_TURN_AFTER_MS) {
      this.lastSize = Infinity;
      this.travelled = 0;
      this.pushed = undefined;
    }
    const isFading = size <= this.lastSize;
    this.lastAt = atMs;
    this.lastSize = size;
    this.travelled += size;
    if (this.pushed === undefined) {
      this.options.move(distance, !isWheelStep);
      const isSlow =
        !isWheelStep && isFading && size <= SLOW_STEP && this.travelled > TRAVEL_BEFORE_CATCH;
      if (isSlow && this.options.catchRest(-Math.sign(distance), SLOW_REACH)) {
        this.pushed = 0;
      }
    } else {
      this.pushAgainstCatch(distance);
    }
    clearTimeout(this.restTimer);
    this.restTimer = setTimeout(() => {
      if (this.pushed === undefined) {
        this.options.catchRest(-Math.sign(distance));
      }
    }, REST_AFTER_MS);
  }

  private pushAgainstCatch(distance: number): void {
    const pushed = (this.pushed ?? 0) + distance;
    this.pushed = pushed;
    if (Math.abs(pushed) > BREAKS_FREE) {
      this.pushed = undefined;
      this.travelled = 0;
      this.options.move(pushed, true);
    }
  }
}
