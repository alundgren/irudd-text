import type { AuthorityEvent } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { quote, requireRule } from "../engine/rules.ts";
import { MAX_REVISIONS_BEHIND } from "./steps.ts";

const WRITER_OF_LOADED_TEXT = "disk";

export type HistoryAction = "undo" | "redo";
export type CommitEvent = Extract<AuthorityEvent, { readonly kind: "buffer_committed" }>;

export interface HistoryActionInProgress {
  readonly actorId: string;
  readonly direction: HistoryAction;
}

export interface Character {
  readonly id: number;
  readonly char: string;
  readonly writer: string;
}

export interface RemovedPiece {
  readonly from: number;
  readonly to: number;
  readonly characters: readonly Character[];
}

export interface CommitFootprint {
  readonly rev: number;
  readonly actorId: string;
  readonly textBefore: string;
  readonly charactersBefore: readonly Character[];
  readonly removedPieces: readonly RemovedPiece[];
  readonly insertedIds: readonly number[];
}

export interface ReversibleStep {
  readonly rev: number;
  readonly textBefore: string;
  readonly charactersBefore: readonly Character[];
  readonly removedPieces: readonly RemovedPiece[];
  readonly mayBelongToPreviousStep: boolean;
  readonly acceptsMoreTyping: boolean;
  insertedIds: readonly number[];
}

export interface ActorHistory {
  undoable: ReversibleStep[];
  redoable: ReversibleStep[];
  olderUndoableStepsUnknown: boolean;
}

export interface BufferModel {
  readonly uri: DocumentUri;
  readonly loadId: string;
  rev: number;
  text: string;
  characters: readonly Character[];
  nextCharacterId: number;
  latestCommit: CommitFootprint | undefined;
  readonly textAtRevision: Map<number, string>;
  readonly charactersAtRevision: Map<number, readonly Character[]>;
  readonly histories: Map<string, ActorHistory>;
}

export type FileLineEnding = "lf" | "crlf";

export interface FileModel {
  readonly path: string;
  buffer: BufferModel | undefined;
  savedText: string | undefined;
  lineEndingTheEditorWrites: FileLineEnding;
  fileTextThatRaisedConflict: string | undefined;
  unsavedTextKeptForRecovery: string | undefined;
  editedSinceBufferMatchedFile: boolean;
  readonly fileTextsTheEditorSaw: Set<string>;
  readonly earlierLoadIds: string[];
}

export interface OpenedBuffer {
  readonly uri: DocumentUri;
  readonly loadId: string;
  readonly rev: number;
  readonly content: string;
  readonly recoveredFromStore: boolean;
}

export function withUnixLineEndings(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

export function createFileModel(path: string): FileModel {
  return {
    path,
    buffer: undefined,
    savedText: undefined,
    lineEndingTheEditorWrites: "lf",
    fileTextThatRaisedConflict: undefined,
    unsavedTextKeptForRecovery: undefined,
    editedSinceBufferMatchedFile: false,
    fileTextsTheEditorSaw: new Set(),
    earlierLoadIds: [],
  };
}

export function mustBeDirty(file: FileModel, bufferText: string): boolean {
  return bufferText !== file.savedText;
}

export function mustShowConflict(file: FileModel): boolean {
  return file.fileTextThatRaisedConflict !== undefined;
}

function lineEndingOf(rawFileText: string): FileLineEnding | undefined {
  if (!/[\r\n]/.test(rawFileText)) {
    return undefined;
  }
  return rawFileText.includes("\r\n") ? "crlf" : "lf";
}

function adoptLineEndingOf(file: FileModel, rawFileText: string): void {
  file.lineEndingTheEditorWrites = lineEndingOf(rawFileText) ?? file.lineEndingTheEditorWrites;
}

export function recordFileRead(file: FileModel, bufferText: string, rawFileText: string): string {
  const fileText = withUnixLineEndings(rawFileText);
  if (fileText === bufferText) {
    file.savedText = fileText;
    file.fileTextThatRaisedConflict = undefined;
    adoptLineEndingOf(file, rawFileText);
    return bufferText;
  }
  if (fileText === file.savedText) {
    file.fileTextThatRaisedConflict = undefined;
    adoptLineEndingOf(file, rawFileText);
    return bufferText;
  }
  if (bufferText !== file.savedText) {
    file.fileTextThatRaisedConflict = fileText;
    return bufferText;
  }
  file.savedText = fileText;
  file.fileTextThatRaisedConflict = undefined;
  adoptLineEndingOf(file, rawFileText);
  return fileText;
}

export function recordOpened(file: FileModel, opened: OpenedBuffer, rawFileText: string): void {
  const fileText = withUnixLineEndings(rawFileText);
  const recovered = file.unsavedTextKeptForRecovery;
  file.fileTextThatRaisedConflict = undefined;
  if (recovered === undefined) {
    requireRule(
      opened.content === fileText && !opened.recoveredFromStore,
      () =>
        `A file with no unsaved work to recover must open showing the disk text ${quote(fileText)}, got ${quote(opened.content)} (recovered=${opened.recoveredFromStore}).`,
    );
    file.savedText = fileText;
    file.lineEndingTheEditorWrites = lineEndingOf(rawFileText) ?? "lf";
  } else {
    requireRule(
      opened.content === recovered && opened.recoveredFromStore,
      () =>
        `Unsaved text ${quote(recovered)} should come back after a restart, got ${quote(opened.content)} (recovered=${opened.recoveredFromStore}).`,
    );
    recordFileRead(file, recovered, rawFileText);
  }
  const characters = opened.content
    .split("")
    .map((char, id) => ({ id, char, writer: WRITER_OF_LOADED_TEXT }));
  file.buffer = {
    uri: opened.uri,
    loadId: opened.loadId,
    rev: opened.rev,
    text: opened.content,
    characters,
    nextCharacterId: characters.length,
    latestCommit: undefined,
    textAtRevision: new Map([[opened.rev, opened.content]]),
    charactersAtRevision: new Map([[opened.rev, characters]]),
    histories: new Map(),
  };
  file.fileTextsTheEditorSaw.add(fileText);
  file.editedSinceBufferMatchedFile = opened.content !== fileText;
  file.unsavedTextKeptForRecovery = undefined;
}

export function recordClosed(file: FileModel, buffer: BufferModel): void {
  file.earlierLoadIds.push(buffer.loadId);
  file.buffer = undefined;
  file.unsavedTextKeptForRecovery = undefined;
  file.fileTextThatRaisedConflict = undefined;
}

export function recordRestart(file: FileModel): void {
  const buffer = file.buffer;
  if (!buffer) {
    return;
  }
  file.unsavedTextKeptForRecovery = buffer.text === file.savedText ? undefined : buffer.text;
  file.fileTextThatRaisedConflict = undefined;
  file.earlierLoadIds.push(buffer.loadId);
  file.buffer = undefined;
}

export type SaveExpectation =
  | { readonly save: "refuses" }
  | { readonly save: "leaves the file alone"; readonly bufferText: string }
  | { readonly save: "writes"; readonly bufferText: string; readonly rawFileText: string };

function expectWrite(file: FileModel, bufferText: string): SaveExpectation {
  file.savedText = bufferText;
  file.fileTextThatRaisedConflict = undefined;
  const rawFileText =
    file.lineEndingTheEditorWrites === "crlf" ? bufferText.replace(/\n/g, "\r\n") : bufferText;
  return { save: "writes", bufferText, rawFileText };
}

export function recordSaveAttempt(
  file: FileModel,
  bufferText: string,
  rawFileText: string,
  force: boolean,
): SaveExpectation {
  if (force) {
    return expectWrite(file, bufferText);
  }
  if (mustShowConflict(file)) {
    return { save: "refuses" };
  }
  const fileText = withUnixLineEndings(rawFileText);
  const fileHoldsWhatTheEditorLastSaw = fileText === file.savedText;
  const fileHoldsTheBufferText = fileText === bufferText;
  const bufferHasUnsavedText = bufferText !== file.savedText;
  if (fileHoldsWhatTheEditorLastSaw) {
    adoptLineEndingOf(file, rawFileText);
    return expectWrite(file, bufferText);
  }
  if (bufferHasUnsavedText && !fileHoldsTheBufferText) {
    file.fileTextThatRaisedConflict = fileText;
    return { save: "refuses" };
  }
  file.savedText = fileText;
  adoptLineEndingOf(file, rawFileText);
  return { save: "leaves the file alone", bufferText: fileText };
}

export function recordKeptBuffer(file: FileModel): void {
  if (file.fileTextThatRaisedConflict !== undefined) {
    file.savedText = file.fileTextThatRaisedConflict;
    file.fileTextThatRaisedConflict = undefined;
  }
}

export function recordReloaded(file: FileModel, rawFileText: string): void {
  file.savedText = withUnixLineEndings(rawFileText);
  adoptLineEndingOf(file, rawFileText);
  file.fileTextThatRaisedConflict = undefined;
}

export function requireFileReadKeptUserPromises(
  file: FileModel,
  read: {
    readonly reader: string;
    readonly textBefore: string;
    readonly fileText: string;
    readonly textAfter: string;
  },
): void {
  const { reader, textBefore, fileText, textAfter } = read;
  requireRule(
    textAfter === textBefore || file.fileTextsTheEditorSaw.has(textBefore),
    () =>
      `${reader} replaced ${quote(textBefore)} with ${quote(textAfter)}. The file never held ${quote(textBefore)} while the editor looked, so it was unsaved text.`,
  );
  requireRule(
    file.editedSinceBufferMatchedFile || textAfter === fileText,
    () =>
      `Nobody edited the buffer since it last matched the file, so ${reader} had to make it follow the file to ${quote(fileText)}. It holds ${quote(textAfter)}.`,
  );
  recordEditorSawFile(file, fileText, textAfter);
}

export function recordEditorSawFile(file: FileModel, fileText: string, bufferText: string): void {
  file.fileTextsTheEditorSaw.add(fileText);
  if (bufferText === fileText) {
    file.editedSinceBufferMatchedFile = false;
  }
}

export function textOf(characters: readonly Character[]): string {
  return characters.map((character) => character.char).join("");
}

export function idsOf(characters: readonly Character[]): number[] {
  return characters.map((character) => character.id);
}

export function followCommit(
  file: FileModel,
  buffer: BufferModel,
  event: CommitEvent,
  historyActionInProgress: HistoryActionInProgress | undefined,
): void {
  requireRule(
    event.rev === buffer.rev + 1,
    () => `Commit rev ${event.rev} was announced after rev ${buffer.rev}.`,
  );
  const undoingActor = historyActionInProgress?.actorId;
  const charactersBefore = buffer.characters;
  const textBefore = buffer.text;
  const nextCharacters: Character[] = [];
  const removedPieces: RemovedPiece[] = [];
  const insertedIds: number[] = [];
  let cursor = 0;
  for (const change of event.changes) {
    requireRule(
      change.from >= cursor && change.to >= change.from && change.to <= charactersBefore.length,
      () => `Commit rev ${event.rev} has a change outside the text: ${JSON.stringify(change)}.`,
    );
    nextCharacters.push(...charactersBefore.slice(cursor, change.from));
    const removed = charactersBefore.slice(change.from, change.to);
    for (const character of removed) {
      requireRule(
        undoingActor === undefined || character.writer === undoingActor,
        () =>
          `Undo or redo by ${undoingActor} removed ${quote(character.char)} from ${quote(textBefore)}, which ${character.writer} wrote last.`,
      );
    }
    if (removed.length > 0) {
      removedPieces.push({ from: change.from, to: change.to, characters: removed });
    }
    for (const char of change.insert.split("")) {
      const id = buffer.nextCharacterId++;
      insertedIds.push(id);
      nextCharacters.push({ id, char, writer: event.actorId });
    }
    cursor = change.to;
  }
  nextCharacters.push(...charactersBefore.slice(cursor));

  buffer.latestCommit = {
    rev: event.rev,
    actorId: event.actorId,
    textBefore,
    charactersBefore,
    removedPieces,
    insertedIds,
  };
  buffer.characters = nextCharacters;
  buffer.text = textOf(nextCharacters);
  buffer.rev = event.rev;
  buffer.textAtRevision.set(event.rev, buffer.text);
  buffer.textAtRevision.delete(event.rev - MAX_REVISIONS_BEHIND - 1);
  buffer.charactersAtRevision.set(event.rev, nextCharacters);
  buffer.charactersAtRevision.delete(event.rev - MAX_REVISIONS_BEHIND - 1);
  if (event.actorId !== WRITER_OF_LOADED_TEXT && buffer.text !== textBefore) {
    file.editedSinceBufferMatchedFile = true;
  }
  requireRule(
    Math.max(event.humanSelection.anchor, event.humanSelection.head) <= buffer.text.length,
    () =>
      `Commit rev ${event.rev} reports the human selection ${JSON.stringify(event.humanSelection)} outside ${quote(buffer.text)}.`,
  );
}
