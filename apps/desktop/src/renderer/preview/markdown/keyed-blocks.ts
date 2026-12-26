import type { Block } from "./blocks.ts";

export interface KeyedBlock {
  readonly key: number;
  readonly block: Block;
}

type Fields = Readonly<Record<string, unknown>>;

const PLACE_FIELDS: ReadonlySet<string> = new Set(["line", "endLine"]);

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null;
}

function isSame(first: unknown, second: unknown, isPlaceIgnored: boolean): boolean {
  if (first === second) {
    return true;
  }
  if (!isFields(first) || !isFields(second)) {
    return false;
  }
  if (Array.isArray(first)) {
    return (
      Array.isArray(second) &&
      first.length === second.length &&
      first.every((part, index) => isSame(part, second[index], isPlaceIgnored))
    );
  }
  if (Array.isArray(second)) {
    return false;
  }
  const firstKeys = Object.keys(first);
  const secondKeys = Object.keys(second);
  if (firstKeys.length !== secondKeys.length) {
    return false;
  }
  for (const name of firstKeys) {
    if (!Object.hasOwn(second, name)) {
      return false;
    }
    const isIgnored = isPlaceIgnored && PLACE_FIELDS.has(name);
    if (!isIgnored && !isSame(first[name], second[name], isPlaceIgnored)) {
      return false;
    }
  }
  return true;
}

function reuseParts<Value>(previous: unknown, next: Value): Value;
function reuseParts(previous: unknown, next: unknown): unknown {
  if (!isFields(previous) || !isFields(next)) {
    return next;
  }
  if (isSame(previous, next, false)) {
    return previous;
  }
  if (Array.isArray(next)) {
    return next.map((part: unknown, index) => reuseParts(previous[index], part));
  }
  return Object.fromEntries(
    Object.entries(next).map(([name, part]) => [name, reuseParts(previous[name], part)]),
  );
}

function isLeafBlock(block: Block): boolean {
  return (
    block.kind === "paragraph" ||
    block.kind === "heading" ||
    block.kind === "code" ||
    block.kind === "rule"
  );
}

export function keyBlocks(
  previous: readonly KeyedBlock[],
  blocks: readonly Block[],
): readonly KeyedBlock[] {
  const shorter = Math.min(previous.length, blocks.length);
  let before = 0;
  while (before < shorter && isSame(previous[before]!.block, blocks[before], false)) {
    before++;
  }
  let after = 0;
  while (
    after < shorter - before &&
    isSame(previous.at(-1 - after)!.block, blocks.at(-1 - after), true)
  ) {
    after++;
  }
  let freshKey = previous.reduce((highest, { key }) => Math.max(highest, key), 0) + 1;
  const shift = previous.length - blocks.length;
  return blocks.map((block, index) => {
    if (index < before) {
      return previous[index]!;
    }
    const isAfter = index >= blocks.length - after;
    const old = isAfter
      ? previous[index + shift]
      : index < previous.length - after
        ? previous[index]
        : undefined;
    if (
      isAfter &&
      old &&
      isLeafBlock(block) &&
      old.block.line === block.line &&
      old.block.endLine === block.endLine
    ) {
      return old;
    }
    return old?.block.kind === block.kind
      ? { key: old.key, block: reuseParts(old.block, block) }
      : { key: freshKey++, block };
  });
}
