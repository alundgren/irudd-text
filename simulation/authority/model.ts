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

export interface BufferModel {
  readonly uri: DocumentUri;
  readonly loadId: string;
  rev: number;
  text: string;
  lastWriterOfEachCharacter: string[];
  readonly textAtRevision: Map<number, string>;
  latestCommit:
    | {
        readonly actorId: string;
        readonly cause: HistoryAction | "edit";
        readonly textBefore: string;
      }
    | undefined;
}

export type FileLineEnding = "lf" | "crlf";

export interface FileModel {
  readonly path: string;
  buffer: BufferModel | undefined;
  savedText: string | undefined;
  lineEndingTheEditorWrites: FileLineEnding;
  fileTextThatRaisedConflict: string | undefined;
  unsavedTextKeptForRecovery: string | undefined;
  readonly earlierLoadIds: string[];
}

export interface OpenedBuffer {
  readonly uri: DocumentUri;
  readonly loadId: string;
  readonly rev: number;
  readonly content: string;
  readonly recoveredFromStore: boolean;
}

export interface HistoryExpectation {
  readonly cause: HistoryAction | "edit";
  readonly mustApply: boolean;
  readonly mustNotApply: boolean;
  readonly textOnceApplied: string | undefined;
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
  file.buffer = {
    uri: opened.uri,
    loadId: opened.loadId,
    rev: opened.rev,
    text: opened.content,
    lastWriterOfEachCharacter: Array.from(opened.content, () => WRITER_OF_LOADED_TEXT),
    textAtRevision: new Map([[opened.rev, opened.content]]),
    latestCommit: undefined,
  };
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

export function expectationForHistoryAction(
  buffer: BufferModel,
  actorId: string,
  direction: HistoryAction,
): HistoryExpectation | undefined {
  const latest = buffer.latestCommit;
  if (latest?.actorId !== actorId) {
    return undefined;
  }
  const reversesLatestCommit = latest.cause !== "edit" && latest.cause !== direction;
  return {
    cause: latest.cause,
    mustApply: direction === "undo" ? latest.cause !== "undo" : latest.cause === "undo",
    mustNotApply: direction === "redo" && latest.cause === "edit",
    textOnceApplied: reversesLatestCommit ? latest.textBefore : undefined,
  };
}

export function followCommit(
  buffer: BufferModel,
  event: CommitEvent,
  historyActionInProgress: HistoryActionInProgress | undefined,
): void {
  requireRule(
    event.rev === buffer.rev + 1,
    () => `Commit rev ${event.rev} was announced after rev ${buffer.rev}.`,
  );
  const undoingActor = historyActionInProgress?.actorId;
  const textBefore = buffer.text;
  let nextText = "";
  const nextWriters: string[] = [];
  let cursor = 0;
  for (const change of event.changes) {
    requireRule(
      change.from >= cursor && change.to >= change.from && change.to <= buffer.text.length,
      () => `Commit rev ${event.rev} has a change outside the text: ${JSON.stringify(change)}.`,
    );
    nextText += buffer.text.slice(cursor, change.from);
    nextWriters.push(...buffer.lastWriterOfEachCharacter.slice(cursor, change.from));
    for (let offset = change.from; offset < change.to; offset++) {
      const writer = buffer.lastWriterOfEachCharacter[offset]!;
      requireRule(
        undoingActor === undefined || writer === undoingActor,
        () =>
          `Undo or redo by ${undoingActor} removed ${quote(buffer.text[offset])} at offset ${offset} of ${quote(buffer.text)}, which ${writer} wrote last.`,
      );
    }
    nextText += change.insert;
    nextWriters.push(...Array.from(change.insert, () => event.actorId));
    cursor = change.to;
  }
  nextText += buffer.text.slice(cursor);
  nextWriters.push(...buffer.lastWriterOfEachCharacter.slice(cursor));

  buffer.text = nextText;
  buffer.lastWriterOfEachCharacter = nextWriters;
  buffer.rev = event.rev;
  const cause = historyActionInProgress?.direction ?? "edit";
  const changedTheText = nextText !== textBefore;
  buffer.latestCommit = changedTheText ? { actorId: event.actorId, cause, textBefore } : undefined;
  buffer.textAtRevision.set(event.rev, nextText);
  buffer.textAtRevision.delete(event.rev - MAX_REVISIONS_BEHIND - 1);
  requireRule(
    Math.max(event.humanSelection.anchor, event.humanSelection.head) <= nextText.length,
    () =>
      `Commit rev ${event.rev} reports the human selection ${JSON.stringify(event.humanSelection)} outside ${quote(nextText)}.`,
  );
}
