import type { WalkValue } from "./walk.ts";

const MOST_PARTS_IN_LINE = 6;

function isGroup(value: WalkValue): value is Exclude<WalkValue, string | number | boolean | null> {
  return typeof value === "object" && value !== null;
}

export function valueInLine(value: WalkValue, longest: number, depth = 0): string {
  const cut = (text: string): string =>
    text.length > longest ? `${text.slice(0, Math.max(1, longest - 1))}…` : text;
  if (!isGroup(value)) {
    return cut(typeof value === "string" ? JSON.stringify(value) : String(value));
  }
  const parts = Object.entries(value);
  const isList = Array.isArray(value);
  if (parts.length > 0 && depth > 2) {
    return isList ? `[${parts.length}]` : "{…}";
  }
  const shown = parts
    .slice(0, MOST_PARTS_IN_LINE)
    .map(([name, part]) =>
      isList
        ? valueInLine(part, longest, depth + 1)
        : `${name}: ${valueInLine(part, longest, depth + 1)}`,
    );
  if (parts.length > MOST_PARTS_IN_LINE) {
    shown.push("…");
  }
  const inside = shown.join(", ");
  return cut(isList ? `[${inside}]` : parts.length === 0 ? "{}" : `{ ${inside} }`);
}

export interface PartOfValue {
  readonly name: string;
  readonly path: string;
  readonly value: WalkValue;
}

export function partsOfValue(value: WalkValue, path: string): readonly PartOfValue[] {
  if (!isGroup(value)) {
    return [];
  }
  const isList = Array.isArray(value);
  return Object.entries(value).map(([name, part]) => ({
    name,
    path: isList ? `${path}[${name}]` : `${path}.${name}`,
    value: part,
  }));
}
