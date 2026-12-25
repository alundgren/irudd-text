import type { WalkStep, WalkValue, WalkValues } from "./walk.ts";

const PART_OF_PATH = /\.?([\p{L}_$][\p{L}\p{N}_$ ]*)|\[(\d+)\]/uy;

function partsOf(expression: string): readonly string[] | undefined {
  const parts: string[] = [];
  PART_OF_PATH.lastIndex = 0;
  while (PART_OF_PATH.lastIndex < expression.length) {
    const found = PART_OF_PATH.exec(expression);
    if (!found) {
      return undefined;
    }
    parts.push((found[1] ?? found[2] ?? "").trim());
  }
  return parts;
}

function partIn(value: WalkValue | undefined, name: string): WalkValue | undefined {
  if (typeof value === "string" || Array.isArray(value)) {
    return name === "length" ? value.length : (value[Number(name)] as WalkValue | undefined);
  }
  if (typeof value === "object" && value !== null && Object.hasOwn(value, name)) {
    return (value as WalkValues)[name];
  }
  return undefined;
}

export function valueOf(values: WalkValues, expression: string): WalkValue | undefined {
  const whole = expression.trim();
  if (Object.hasOwn(values, whole)) {
    return values[whole];
  }
  const recorded = Object.keys(values)
    .filter((name) => whole.startsWith(name) && /^[.[]/.test(whole.slice(name.length)))
    .sort((one, other) => other.length - one.length)[0];
  return recorded === undefined
    ? undefined
    : partsOf(whole.slice(recorded.length))?.reduce<WalkValue | undefined>(
        partIn,
        values[recorded],
      );
}

export function isSameValue(one: WalkValue | undefined, other: WalkValue | undefined): boolean {
  return one === other || JSON.stringify(one) === JSON.stringify(other);
}

export interface WatchedAt {
  readonly stepId: string;
  readonly value: WalkValue | undefined;
  readonly hasChanged: boolean;
}

export function historyOf(steps: readonly WalkStep[], expression: string): readonly WatchedAt[] {
  let last: WalkValue | undefined;
  return steps.map(({ id, values }) => {
    const value = valueOf(values, expression);
    const hasChanged = value !== undefined && !isSameValue(value, last);
    last = value === undefined ? last : value;
    return { stepId: id, value, hasChanged };
  });
}
