import type { TextChange } from "@irudd-text/core";

export interface CharacterToken {
  readonly id: number;
  readonly char: string;
  readonly writer: string;
}

export interface TokenGenerator {
  nextId: number;
}

export interface TokenChange {
  readonly from: number;
  readonly to: number;
  readonly insertTokens: readonly CharacterToken[];
}

export type InsertBias = "before" | "after";

export interface MappedTokenEdit {
  readonly nextTokens: CharacterToken[];
  readonly appliedChanges: readonly TextChange[];
}

export function createTokenGenerator(): TokenGenerator {
  return { nextId: 1 };
}

export function createTokens(
  generator: TokenGenerator,
  text: string,
  writer: string,
): CharacterToken[] {
  const tokens: CharacterToken[] = [];
  for (let index = 0; index < text.length; index++) {
    tokens.push({ id: generator.nextId++, char: text[index]!, writer });
  }
  return tokens;
}

export function tokensToText(tokens: readonly CharacterToken[]): string {
  return tokens.map((token) => token.char).join("");
}

export function applyTextChangesToTokens(
  generator: TokenGenerator,
  tokens: readonly CharacterToken[],
  changes: readonly TextChange[],
  writer: string,
): CharacterToken[] {
  const next: CharacterToken[] = [];
  let cursor = 0;
  for (const change of changes) {
    next.push(...tokens.slice(cursor, change.from));
    next.push(...createTokens(generator, change.insert, writer));
    cursor = change.to;
  }
  next.push(...tokens.slice(cursor));
  return next;
}

export function indexTokensById(tokens: readonly CharacterToken[]): Map<number, number> {
  const positions = new Map<number, number>();
  for (let index = 0; index < tokens.length; index++) {
    positions.set(tokens[index]!.id, index);
  }
  return positions;
}

export function minimalChangeBetween(
  before: string,
  after: string,
): { readonly from: number; readonly to: number; readonly insert: string } | undefined {
  if (before === after) {
    return undefined;
  }
  const minLength = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < minLength && before[prefix] === after[prefix]) {
    prefix++;
  }
  const maxSuffix = minLength - prefix;
  let suffix = 0;
  while (
    suffix < maxSuffix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }
  return {
    from: prefix,
    to: before.length - suffix,
    insert: after.slice(prefix, after.length - suffix),
  };
}

export function diffTokenSequences(
  fromTokens: readonly CharacterToken[],
  toTokens: readonly CharacterToken[],
): readonly TokenChange[] {
  const toIndexById = indexTokensById(toTokens);
  const changes: TokenChange[] = [];
  let fromPrev = -1;
  let toPrev = -1;

  for (let fromIndex = 0; fromIndex < fromTokens.length; fromIndex++) {
    const toIndex = toIndexById.get(fromTokens[fromIndex]!.id);
    if (toIndex === undefined) {
      continue;
    }
    if (fromIndex > fromPrev + 1 || toIndex > toPrev + 1) {
      changes.push({
        from: fromPrev + 1,
        to: fromIndex,
        insertTokens: toTokens.slice(toPrev + 1, toIndex),
      });
    }
    fromPrev = fromIndex;
    toPrev = toIndex;
  }

  if (fromTokens.length > fromPrev + 1 || toTokens.length > toPrev + 1) {
    changes.push({
      from: fromPrev + 1,
      to: fromTokens.length,
      insertTokens: toTokens.slice(toPrev + 1),
    });
  }
  return changes;
}

function lastSurvivingPositionBefore(
  baseTokens: readonly CharacterToken[],
  curIndexById: ReadonlyMap<number, number>,
  baseOffset: number,
): number {
  for (let index = baseOffset - 1; index >= 0; index--) {
    const curPos = curIndexById.get(baseTokens[index]!.id);
    if (curPos !== undefined) {
      return curPos;
    }
  }
  return -1;
}

function insertPositionInCurrent(
  baseTokens: readonly CharacterToken[],
  currentTokens: readonly CharacterToken[],
  curIndexById: ReadonlyMap<number, number>,
  baseOffset: number,
  bias: InsertBias,
): number {
  if (bias === "after") {
    if (baseOffset === baseTokens.length) {
      return currentTokens.length;
    }
    const rightPos = curIndexById.get(baseTokens[baseOffset]!.id);
    if (rightPos !== undefined) {
      return rightPos;
    }
  }
  return lastSurvivingPositionBefore(baseTokens, curIndexById, baseOffset) + 1;
}

function collectInsertionsByPosition(
  baseTokens: readonly CharacterToken[],
  currentTokens: readonly CharacterToken[],
  curIndexById: ReadonlyMap<number, number>,
  changes: readonly TokenChange[],
  bias: InsertBias,
): {
  readonly deletedIds: Set<number>;
  readonly insertsAt: Map<number, CharacterToken[]>;
} {
  const deletedIds = new Set<number>();
  const insertsAt = new Map<number, CharacterToken[]>();
  for (const change of changes) {
    for (let index = change.from; index < change.to; index++) {
      deletedIds.add(baseTokens[index]!.id);
    }
    if (change.insertTokens.length > 0) {
      const position = insertPositionInCurrent(
        baseTokens,
        currentTokens,
        curIndexById,
        change.to,
        bias,
      );
      const bucket = insertsAt.get(position) ?? [];
      bucket.push(...change.insertTokens);
      insertsAt.set(position, bucket);
    }
  }
  return { deletedIds, insertsAt };
}

function pushTextChange(changes: TextChange[], from: number, to: number, insert: string): void {
  const previous = changes[changes.length - 1];
  if (previous && previous.to === from) {
    changes[changes.length - 1] = {
      from: previous.from,
      to,
      insert: previous.insert + insert,
    };
    return;
  }
  changes.push({ from, to, insert });
}

export function mapTokenChanges(
  baseTokens: readonly CharacterToken[],
  currentTokens: readonly CharacterToken[],
  changes: readonly TokenChange[],
  bias: InsertBias,
): MappedTokenEdit {
  const curIndexById = indexTokensById(currentTokens);
  const { deletedIds, insertsAt } = collectInsertionsByPosition(
    baseTokens,
    currentTokens,
    curIndexById,
    changes,
    bias,
  );
  const nextTokens: CharacterToken[] = [];
  const appliedChanges: TextChange[] = [];

  for (let curIndex = 0; curIndex <= currentTokens.length; curIndex++) {
    const inserted = insertsAt.get(curIndex);
    if (inserted) {
      nextTokens.push(...inserted);
      pushTextChange(appliedChanges, curIndex, curIndex, tokensToText(inserted));
    }
    if (curIndex === currentTokens.length) {
      break;
    }
    const token = currentTokens[curIndex]!;
    if (deletedIds.has(token.id)) {
      pushTextChange(appliedChanges, curIndex, curIndex + 1, "");
    } else {
      nextTokens.push(token);
    }
  }
  return { nextTokens, appliedChanges };
}

export function interveningTouchedRange(
  baseTokens: readonly CharacterToken[],
  currentTokens: readonly CharacterToken[],
  from: number,
  to: number,
): boolean {
  const curIndexById = indexTokensById(currentTokens);
  const checkStart = Math.max(0, from - 1);
  const checkEnd = Math.min(baseTokens.length - 1, to);
  for (let index = checkStart; index <= checkEnd; index++) {
    if (!curIndexById.has(baseTokens[index]!.id)) {
      return true;
    }
  }
  const leftCurPos = from > 0 ? curIndexById.get(baseTokens[from - 1]!.id)! : -1;
  const rightCurPos =
    to < baseTokens.length ? curIndexById.get(baseTokens[to]!.id)! : currentTokens.length;
  return rightCurPos - leftCurPos - 1 > to - from;
}
