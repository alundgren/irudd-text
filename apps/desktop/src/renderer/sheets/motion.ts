const LONGEST_FRAME_SECONDS = 0.032;
const RESTING_DISTANCE = 0.5;
const RESTING_SPEED = 10;

export interface SpringFeel {
  readonly pull: number;
  readonly drag: number;
}

export const SLIDING: SpringFeel = { pull: 300, drag: 32 };
const EASING_RATE = 18;
export const HAND_RATE = 30;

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

export function easedPart(seconds: number, rate = EASING_RATE): number {
  return 1 - Math.exp(-rate * seconds);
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
