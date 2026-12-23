const LONGEST_FRAME_SECONDS = 0.032;
const RESTING_DISTANCE = 0.3;
const RESTING_SPEED = 4;

export interface SpringFeel {
  readonly pull: number;
  readonly drag: number;
}

export const SETTLING: SpringFeel = { pull: 520, drag: 34 };
export const SLIDING: SpringFeel = { pull: 190, drag: 19 };
export const PULLING_BACK: SpringFeel = { pull: 150, drag: 24 };
export const THROW_FRICTION = 4.2;
const EASING_RATE = 13;

export interface Moving {
  value: number;
  speed: number;
}

export function still(value = 0): Moving {
  return { value, speed: 0 };
}

export function frameSeconds(milliseconds: number): number {
  return Math.min(LONGEST_FRAME_SECONDS, Math.max(0, milliseconds / 1_000));
}

export function easedPart(seconds: number): number {
  return 1 - Math.exp(-EASING_RATE * seconds);
}

export function easeTowards(value: number, goal: number, part: number, near: number): number {
  return Math.abs(value - goal) < near ? goal : value + (goal - value) * part;
}

export function springTowards(
  moving: Moving,
  target: number,
  feel: SpringFeel,
  seconds: number,
): boolean {
  moving.speed += (-feel.pull * (moving.value - target) - feel.drag * moving.speed) * seconds;
  moving.value += moving.speed * seconds;
  const isResting =
    Math.abs(moving.value - target) < RESTING_DISTANCE && Math.abs(moving.speed) < RESTING_SPEED;
  if (isResting) {
    moving.value = target;
    moving.speed = 0;
  }
  return !isResting;
}

export function glideWithin(
  moving: Moving,
  limits: { readonly smallest: number; readonly largest: number },
  seconds: number,
): boolean {
  const nearestAllowed = Math.max(limits.smallest, Math.min(limits.largest, moving.value));
  if (nearestAllowed !== moving.value) {
    const sideBefore = Math.sign(moving.value - nearestAllowed);
    const isMoving = springTowards(moving, nearestAllowed, PULLING_BACK, seconds);
    const hasPassedTheEdge = Math.sign(moving.value - nearestAllowed) === -sideBefore;
    if (hasPassedTheEdge) {
      Object.assign(moving, still(nearestAllowed));
    }
    return isMoving && !hasPassedTheEdge;
  }
  if (Math.abs(moving.speed) < RESTING_SPEED) {
    moving.speed = 0;
    return false;
  }
  moving.value += moving.speed * seconds;
  moving.speed *= Math.exp(-THROW_FRICTION * seconds);
  return true;
}
