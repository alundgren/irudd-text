import { quote, requireRule } from "../engine/rules.ts";
import { idsOf, textOf, type BufferModel, type Character } from "./model.ts";

export interface OlderEdit {
  readonly editor: string;
  readonly textTheEditorSaw: readonly Character[];
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export type OlderEditExpectation = "must apply" | "must be refused" | "may do either";

export function expectationForOlderBlockEdit(
  buffer: BufferModel,
  edit: OlderEdit,
): OlderEditExpectation {
  const currentIds = idsOf(buffer.characters);
  const blockPositions = edit.textTheEditorSaw
    .slice(edit.from, edit.to)
    .map((character) => currentIds.indexOf(character.id));
  const blockIsAsTheEditorSawIt = blockPositions.every(
    (position, index) => position >= 0 && position === blockPositions[0]! + index,
  );
  if (!blockIsAsTheEditorSawIt) {
    return "must be refused";
  }
  const first = blockPositions[0]!;
  const last = blockPositions[blockPositions.length - 1]!;
  const neighbourBefore = edit.textTheEditorSaw[edit.from - 1];
  const neighbourAfter = edit.textTheEditorSaw[edit.to];
  const nothingNewBefore =
    neighbourBefore === undefined ? first === 0 : currentIds[first - 1] === neighbourBefore.id;
  const nothingNewAfter =
    neighbourAfter === undefined
      ? last === currentIds.length - 1
      : currentIds[last + 1] === neighbourAfter.id;
  return nothingNewBefore && nothingNewAfter ? "must apply" : "may do either";
}

export function requireTextSitsBetweenItsOldNeighbours(
  what: string,
  characters: readonly Character[],
  placed: { readonly start: number; readonly length: number },
  old: { readonly text: readonly Character[]; readonly from: number; readonly to: number },
): void {
  const positionById = new Map(characters.map((character, index) => [character.id, index]));
  for (const [index, character] of old.text.entries()) {
    const position = positionById.get(character.id);
    if (position === undefined || (index >= old.from && index < old.to)) {
      continue;
    }
    const mustComeFirst = index < old.from;
    requireRule(
      mustComeFirst ? position < placed.start : position >= placed.start + placed.length,
      () =>
        `${what} landed at offset ${placed.start} of ${quote(textOf(characters))}. It belongs ${mustComeFirst ? "after" : "before"} the ${quote(character.char)} that was at offset ${index} of ${quote(textOf(old.text))} and is now at offset ${position}.`,
    );
  }
}

export function startOfUnbrokenRun(
  characters: readonly Character[],
  ids: readonly number[],
): number | undefined {
  const start = characters.findIndex((character) => character.id === ids[0]);
  const isUnbroken = ids.every((id, index) => characters[start + index]?.id === id);
  return start >= 0 && isUnbroken ? start : undefined;
}

export function requireOlderEditLanded(buffer: BufferModel, edit: OlderEdit): void {
  const commit = buffer.latestCommit;
  requireRule(
    commit !== undefined && commit.actorId === edit.editor,
    () => `${edit.editor} edited an older revision and no commit of theirs was announced.`,
  );
  const sawText = textOf(edit.textTheEditorSaw);
  const aliveBefore = new Set(idsOf(commit.charactersBefore));
  const mustBeRemoved = edit.textTheEditorSaw
    .slice(edit.from, edit.to)
    .filter((character) => aliveBefore.has(character.id));
  const removed = commit.removedPieces.flatMap((piece) => piece.characters);
  requireRule(
    idsOf(removed).join() === idsOf(mustBeRemoved).join(),
    () =>
      `${edit.editor} replaced offsets ${edit.from} to ${edit.to} of ${quote(sawText)}. Of that, ${quote(textOf(mustBeRemoved))} was still in ${quote(commit.textBefore)} and had to go, and nothing else. Removed: ${quote(textOf(removed))}, leaving ${quote(buffer.text)}.`,
  );
  if (edit.insert === "") {
    requireRule(
      commit.insertedIds.length === 0,
      () => `${edit.editor} only deleted text, and the commit added some: ${quote(buffer.text)}.`,
    );
    return;
  }
  const start = startOfUnbrokenRun(buffer.characters, commit.insertedIds);
  requireRule(
    start !== undefined &&
      buffer.text.slice(start, start + commit.insertedIds.length) === edit.insert,
    () =>
      `${edit.editor} wrote ${quote(edit.insert)} into ${quote(sawText)}. It had to arrive in one piece, and the buffer holds ${quote(buffer.text)}.`,
  );
  requireTextSitsBetweenItsOldNeighbours(
    `${quote(edit.insert)} from ${edit.editor}`,
    buffer.characters,
    { start, length: edit.insert.length },
    { text: edit.textTheEditorSaw, from: edit.from, to: edit.to },
  );
}

export function requireOnlySeenTextWasRemoved(
  buffer: BufferModel,
  editor: string,
  textTheEditorSaw: readonly Character[],
): void {
  const seenIds = new Set(idsOf(textTheEditorSaw));
  const removed = buffer.latestCommit?.removedPieces.flatMap((piece) => piece.characters) ?? [];
  for (const character of removed) {
    requireRule(
      seenIds.has(character.id),
      () =>
        `${editor} rewrote ${quote(textOf(textTheEditorSaw))} and that removed ${quote(character.char)}, which ${character.writer} wrote after ${editor} had read the buffer.`,
    );
  }
}
