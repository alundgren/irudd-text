import { uriAfterMove, type FileMove } from "./file-move.ts";
import type { ChangeSet, DocumentUri, Text } from "./types.ts";

export interface Anchor {
  readonly from: number;
  readonly to: number;
}

export interface Place {
  readonly uri: DocumentUri;
  readonly anchor: Anchor;
  readonly quote?: string | undefined;
}

export type MovePlace = (place: Place) => Place;

interface OnePlace {
  readonly uri: DocumentUri;
  readonly anchor?: Anchor | undefined;
  readonly quote?: string | undefined;
  readonly head?: Place | undefined;
}

interface MarksAndAnswers {
  readonly marks: readonly OnePlace[];
  readonly answers: readonly { readonly place?: Place | undefined }[];
}

interface SheetsAndPointers {
  readonly sheets: readonly { readonly place: Place }[];
  readonly pointers: readonly { readonly from: Place; readonly to: Place }[];
}

interface Sheets {
  readonly sheets: readonly { readonly uri: DocumentUri }[];
  readonly shown: readonly DocumentUri[];
  readonly activeUri?: DocumentUri | undefined;
}

const START: Anchor = { from: 0, to: 0 };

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

export function followText(uri: DocumentUri, change: ChangeSet): MovePlace {
  const clamp = (offset: number): number => Math.max(0, Math.min(change.baseLength, offset));
  return (place) => {
    if (place.uri !== uri) {
      return place;
    }
    const from = change.mapPos(clamp(place.anchor.from), 1);
    const to = Math.max(from, change.mapPos(clamp(place.anchor.to), -1));
    return { ...place, anchor: { from, to } };
  };
}

export function followFile(move: FileMove): MovePlace {
  return (place) => ({ ...place, uri: uriAfterMove(place.uri, move) });
}

export function moveMark<Mark extends OnePlace>(mark: Mark, move: MovePlace): Mark {
  const own: Place = { uri: mark.uri, anchor: mark.anchor ?? START, quote: mark.quote };
  const moved = move(own);
  const head = mark.head && move(mark.head);
  if (moved === own && head === mark.head) {
    return mark;
  }
  return {
    ...mark,
    uri: moved.uri,
    ...(mark.anchor ? { anchor: moved.anchor } : {}),
    ...(head ? { head } : {}),
  };
}

export function moveQuestion<Question extends MarksAndAnswers>(
  question: Question,
  move: MovePlace,
): Question {
  return {
    ...question,
    marks: question.marks.map((mark) => moveMark(mark, move)),
    answers: question.answers.map((answer) =>
      answer.place ? { ...answer, place: move(answer.place) } : answer,
    ),
  };
}

export function sceneTouches(scene: SheetsAndPointers, uri: DocumentUri): boolean {
  return scene.sheets.some((sheet) => sheet.place.uri === uri);
}

export function moveScene<Scene extends SheetsAndPointers>(scene: Scene, move: MovePlace): Scene {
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

export function arrangementAfterMove<Arrangement extends Sheets>(
  arrangement: Arrangement,
  move: FileMove,
): Arrangement {
  const { sheets, shown, activeUri } = arrangement;
  return {
    ...arrangement,
    sheets: sheets.map((sheet) => ({ ...sheet, uri: uriAfterMove(sheet.uri, move) })),
    shown: shown.map((uri) => uriAfterMove(uri, move)),
    activeUri: activeUri && uriAfterMove(activeUri, move),
  };
}
