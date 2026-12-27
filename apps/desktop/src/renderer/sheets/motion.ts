const LONGEST_FRAME_SECONDS = 0.032;

export const SETTLING_RATE = 30;
export const STASH_RATE = 16;
const EASING_RATE = 18;
export const HAND_RATE = 34;
export const FILE_LIST_RATE = 22;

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
  rate: number,
  seconds: number,
  near: number,
): boolean {
  const distance = moving.value - target;
  const push = moving.speed + rate * distance;
  const left = Math.exp(-rate * seconds);
  moving.value = target + (distance + push * seconds) * left;
  moving.speed = (moving.speed - rate * push * seconds) * left;
  const isResting = Math.abs(moving.value - target) < near && Math.abs(moving.speed) < near * rate;
  if (isResting) {
    moving.value = target;
    moving.speed = 0;
  }
  return !isResting;
}
