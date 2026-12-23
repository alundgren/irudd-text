import {
  createChangeSet,
  uriAfterMove,
  type ChangeSet,
  type FileMove,
  type Text,
  type TextChange,
} from "@irudd-text/core";
import type { Anchor, Mark, Place, Question, Scene } from "./desk-schemas.ts";

const MAX_QUOTE_LENGTH = 200;

export function anchorForLines(text: Text, startLine: number, endLine: number): Anchor {
  const first = Math.max(1, Math.min(text.lines, Math.trunc(startLine)));
  const last = Math.max(first, Math.min(text.lines, Math.trunc(endLine)));
  return { from: text.line(first).from, to: text.line(last).to };
}

export function linesOfAnchor(
  text: Text,
  anchor: Anchor,
): { readonly startLine: number; readonly endLine: number } {
  const from = Math.max(0, Math.min(text.length, anchor.from));
  const to = Math.max(from, Math.min(text.length, anchor.to));
  return { startLine: text.lineAt(from).number, endLine: text.lineAt(to).number };
}

export function quoteAt(text: Text, anchor: Anchor): string {
  const { startLine, endLine } = linesOfAnchor(text, anchor);
  for (let number = startLine; number <= endLine; number++) {
    const line = text.line(number).text.trim();
    if (line.length > 0) {
      return line.slice(0, MAX_QUOTE_LENGTH);
    }
  }
  return "";
}

function mapAnchor(anchor: Anchor, changeSet: ChangeSet): Anchor {
  const clamp = (offset: number): number => Math.max(0, Math.min(changeSet.baseLength, offset));
  const from = changeSet.mapPos(clamp(anchor.from), 1);
  return { from, to: Math.max(from, changeSet.mapPos(clamp(anchor.to), -1)) };
}

function anchorNearQuote(text: Text, anchor: Anchor, quote: string): Anchor {
  const { startLine, endLine } = linesOfAnchor(text, anchor);
  if (quote.length === 0 || quoteAt(text, anchor) === quote) {
    return anchorForLines(text, startLine, endLine);
  }
  for (let distance = 0; distance < text.lines; distance++) {
    for (const candidate of [startLine - distance, startLine + distance]) {
      const isInText = candidate >= 1 && candidate <= text.lines;
      if (isInText && text.line(candidate).text.trim().slice(0, MAX_QUOTE_LENGTH) === quote) {
        return anchorForLines(text, candidate, candidate + (endLine - startLine));
      }
    }
  }
  return anchorForLines(text, startLine, endLine);
}

type MovePlace = (place: Place) => Place;

export function moveMark(mark: Mark, move: MovePlace): Mark {
  const head = mark.head ? move(mark.head) : undefined;
  const { uri, anchor } = move({
    uri: mark.uri,
    anchor: mark.anchor ?? { from: 0, to: 0 },
    quote: mark.quote,
  });
  return { ...mark, uri, ...(mark.anchor ? { anchor } : {}), ...(head ? { head } : {}) };
}

export function moveQuestion(question: Question, move: MovePlace): Question {
  return {
    ...question,
    marks: question.marks.map((mark) => moveMark(mark, move)),
    answers: question.answers.map((answer) =>
      answer.place ? { ...answer, place: move(answer.place) } : answer,
    ),
  };
}

export function moveScene(scene: Scene, move: MovePlace): Scene {
  return {
    ...scene,
    sheets: scene.sheets.map((sheet) => ({ ...sheet, place: move(sheet.place) })),
    pointers: scene.pointers.map((pointer) => ({
      ...pointer,
      from: move(pointer.from),
      to: move(pointer.to),
    })),
  };
}

export function followChanges(
  uri: string,
  baseLength: number,
  changes: readonly TextChange[],
): MovePlace {
  const changeSet = createChangeSet(baseLength, changes);
  return (place) =>
    place.uri === uri ? { ...place, anchor: mapAnchor(place.anchor, changeSet) } : place;
}

export function followFile(move: FileMove): MovePlace {
  return (place) => ({ ...place, uri: uriAfterMove(place.uri, move) });
}

export function findAgainIn(uri: string, text: Text): MovePlace {
  return (place) =>
    place.uri === uri
      ? { ...place, anchor: anchorNearQuote(text, place.anchor, place.quote ?? "") }
      : place;
}
