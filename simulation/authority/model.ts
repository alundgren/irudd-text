import type { AuthorityEvent, StructuredBufferEdit } from "@irudd-text/authority";
import type { DocumentUri, SelectionRange } from "@irudd-text/core";
import { quote, requireRule } from "../engine/rules.ts";
import {
  requireUserDiskReadLaws,
  type DiskReadExpectation,
  type DiskReadObserved,
} from "./disk-sync-model.ts";
import {
  commitHistoryAction,
  createActorHistory,
  predictHistoryAction,
  recordOwnEditOnHistory,
  recordRemoteEditOnHistory,
  type ActorHistoryModel,
  type HistoryDirection,
  type HistoryPrediction,
} from "./history-model.ts";
import { MAX_REVISIONS_BEHIND } from "./steps.ts";
import {
  applyTextChangesToTokens,
  createTokenGenerator,
  createTokens,
  interveningTouchedRange,
  mapTokenChanges,
  minimalChangeBetween,
  tokensToText,
  type CharacterToken,
  type TokenGenerator,
} from "./token-model.ts";

const WRITER_OF_LOADED_TEXT = "disk";
const INITIAL_SELECTION: SelectionRange = { anchor: 0, head: 0 };

export type HistoryAction = HistoryDirection;
export type CommitEvent = Extract<AuthorityEvent, { readonly kind: "buffer_committed" }>;

export type CommitContext =
  | {
      readonly kind: "edit";
      readonly groupable: boolean;
      readonly recordUndo: boolean;
      readonly timestampMs: number;
    }
  | {
      readonly kind: HistoryAction;
      readonly actorId: string;
      readonly timestampMs: number;
    };

export interface BufferModel {
  readonly uri: DocumentUri;
  readonly loadId: string;
  rev: number;
  text: string;
  readOnly: boolean;
  announcedReadOnly: boolean;
  humanSelection: SelectionRange;
  lastWriterOfEachCharacter: string[];
  tokens: CharacterToken[];
  readonly tokenGenerator: TokenGenerator;
  readonly tokensAtRevision: Map<number, readonly CharacterToken[]>;
  readonly historyByActor: Map<string, ActorHistoryModel>;
}

export interface FileModel {
  readonly path: string;
  buffer: BufferModel | undefined;
  savedText: string | undefined;
  fileTextThatRaisedConflict: string | undefined;
  unsavedTextKeptForRecovery: string | undefined;
  readonly earlierLoadIds: string[];
}

export interface OpenedBuffer {
  readonly uri: DocumentUri;
  readonly loadId: string;
  readonly rev: number;
  readonly content: string;
  readonly dirty: boolean;
  readonly hasDiskConflict: boolean;
  readonly readOnly: boolean;
  readonly recoveredFromStore: boolean;
}

export interface HumanEditExpectation {
  readonly expectedText: string;
}

export type AgentEditExpectation =
  | { readonly mustConflict: true; readonly expectedText: undefined }
  | { readonly mustConflict: false; readonly expectedText: string };

export function withUnixLineEndings(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

export function createFileModel(path: string): FileModel {
  return {
    path,
    buffer: undefined,
    savedText: undefined,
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

function applyDiskReadToFileModel(
  file: FileModel,
  fileText: string,
  expectation: DiskReadExpectation,
): void {
  if (expectation.expectedConflict) {
    file.fileTextThatRaisedConflict = fileText;
    return;
  }
  file.fileTextThatRaisedConflict = undefined;
  if (!expectation.expectedDirty) {
    file.savedText = fileText;
  }
}

export function verifyFileReadAndRecord(
  file: FileModel,
  bufferText: string,
  bufferReadOnly: boolean,
  fileText: string,
  fileReadOnly: boolean,
  observed: DiskReadObserved,
): DiskReadExpectation {
  const expectation = requireUserDiskReadLaws(
    {
      textBefore: bufferText,
      savedTextBefore: file.savedText,
      readOnlyBefore: bufferReadOnly,
      diskText: fileText,
      diskReadOnly: fileReadOnly,
    },
    observed,
  );
  applyDiskReadToFileModel(file, fileText, expectation);
  return expectation;
}

export function recordOpened(
  file: FileModel,
  opened: OpenedBuffer,
  fileText: string,
  fileReadOnly: boolean,
): void {
  const recovered = file.unsavedTextKeptForRecovery;
  file.fileTextThatRaisedConflict = undefined;
  let expectedReadOnly = fileReadOnly;
  if (recovered === undefined) {
    requireRule(
      opened.content === fileText && !opened.recoveredFromStore,
      () =>
        `A file with no unsaved work to recover must open showing the disk text ${quote(fileText)}, got ${quote(opened.content)} (recovered=${opened.recoveredFromStore}).`,
    );
    requireRule(
      !opened.dirty && !opened.hasDiskConflict,
      () =>
        `Freshly opening ${opened.uri} must be clean without conflict, got dirty=${opened.dirty} conflict=${opened.hasDiskConflict}.`,
    );
    file.savedText = fileText;
  } else {
    requireRule(
      opened.content === recovered && opened.recoveredFromStore,
      () =>
        `Unsaved text ${quote(recovered)} should come back after a restart, got ${quote(opened.content)} (recovered=${opened.recoveredFromStore}).`,
    );
    expectedReadOnly = verifyFileReadAndRecord(file, recovered, false, fileText, fileReadOnly, {
      textAfter: opened.content,
      dirtyAfter: opened.dirty,
      conflictAfter: opened.hasDiskConflict,
      readOnlyAfter: opened.readOnly,
    }).expectedReadOnly;
  }
  requireRule(
    opened.readOnly === expectedReadOnly,
    () => `Opening ${opened.uri} should set readOnly=${expectedReadOnly}, got ${opened.readOnly}.`,
  );
  const tokenGenerator = createTokenGenerator();
  const initialTokens = createTokens(tokenGenerator, opened.content, WRITER_OF_LOADED_TEXT);
  file.buffer = {
    uri: opened.uri,
    loadId: opened.loadId,
    rev: opened.rev,
    text: opened.content,
    readOnly: expectedReadOnly,
    announcedReadOnly: opened.readOnly,
    humanSelection: INITIAL_SELECTION,
    lastWriterOfEachCharacter: Array.from(opened.content, () => WRITER_OF_LOADED_TEXT),
    tokens: initialTokens,
    tokenGenerator,
    tokensAtRevision: new Map([[opened.rev, [...initialTokens]]]),
    historyByActor: new Map(),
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

export function saveMustRefuse(file: FileModel, fileText: string, force: boolean): boolean {
  return !force && (mustShowConflict(file) || fileText !== file.savedText);
}

export function recordSaveRefused(file: FileModel, fileText: string): void {
  if (!mustShowConflict(file)) {
    file.fileTextThatRaisedConflict = fileText;
  }
}

export function recordSaved(file: FileModel, writtenText: string): void {
  file.savedText = writtenText;
  file.fileTextThatRaisedConflict = undefined;
}

export function recordKeptBuffer(file: FileModel): void {
  if (file.fileTextThatRaisedConflict !== undefined) {
    file.savedText = file.fileTextThatRaisedConflict;
    file.fileTextThatRaisedConflict = undefined;
  }
}

export function recordReloaded(
  file: FileModel,
  buffer: BufferModel,
  fileText: string,
  fileReadOnly: boolean,
): void {
  file.savedText = fileText;
  file.fileTextThatRaisedConflict = undefined;
  buffer.readOnly = fileReadOnly;
}

export function textAtRevisionOf(buffer: BufferModel, rev: number): string | undefined {
  const tokens = buffer.tokensAtRevision.get(rev);
  return tokens === undefined ? undefined : tokensToText(tokens);
}

export function expectationForHumanEdit(
  buffer: BufferModel,
  edit: {
    readonly baseRev: number;
    readonly from: number;
    readonly to: number;
    readonly insert: string;
  },
): HumanEditExpectation {
  const baseTokens = buffer.tokensAtRevision.get(edit.baseRev);
  requireRule(
    baseTokens !== undefined,
    () => `Model does not have tokens recorded for baseRev ${edit.baseRev}.`,
  );
  const normalizedInsert = withUnixLineEndings(edit.insert);
  const previewGenerator = createTokenGenerator();
  const insertTokens = createTokens(previewGenerator, normalizedInsert, "preview");
  const mapped = mapTokenChanges(
    baseTokens,
    buffer.tokens,
    [{ from: edit.from, to: edit.to, insertTokens }],
    "after",
  );
  return { expectedText: tokensToText(mapped.nextTokens) };
}

function locateMatchOccurrence(
  haystack: string,
  needle: string,
  occurrence: number | undefined,
): number {
  if (needle.length === 0) {
    return -1;
  }
  const target = occurrence ?? 1;
  if (!Number.isInteger(target) || target < 1) {
    return -1;
  }
  let searchFrom = 0;
  let found = -1;
  for (let seen = 0; seen < target; seen++) {
    found = haystack.indexOf(needle, searchFrom);
    if (found < 0) {
      return -1;
    }
    searchFrom = found + needle.length;
  }
  return found;
}

function spanForStructuredEdit(
  baseText: string,
  edit: StructuredBufferEdit,
): { readonly from: number; readonly to: number; readonly insert: string } | undefined {
  if (edit.kind === "replace") {
    return minimalChangeBetween(baseText, withUnixLineEndings(edit.text));
  }
  const normalizedOld = withUnixLineEndings(edit.oldText);
  const normalizedNew = withUnixLineEndings(edit.newText);
  const matchFrom = locateMatchOccurrence(baseText, normalizedOld, edit.occurrence);
  if (matchFrom < 0) {
    return undefined;
  }
  const inner = minimalChangeBetween(normalizedOld, normalizedNew);
  if (!inner) {
    return undefined;
  }
  return {
    from: matchFrom + inner.from,
    to: matchFrom + inner.to,
    insert: inner.insert,
  };
}

export function expectationForAgentEdit(
  buffer: BufferModel,
  options: {
    readonly baseRev: number;
    readonly edit: StructuredBufferEdit;
  },
): AgentEditExpectation {
  const baseTokens = buffer.tokensAtRevision.get(options.baseRev);
  requireRule(
    baseTokens !== undefined,
    () => `Model does not have tokens recorded for baseRev ${options.baseRev}.`,
  );
  const baseText = tokensToText(baseTokens);
  const span = spanForStructuredEdit(baseText, options.edit);
  requireRule(
    span !== undefined,
    () =>
      `Agent edit ${JSON.stringify(options.edit)} had no minimal span against ${quote(baseText)}.`,
  );
  if (options.baseRev < buffer.rev) {
    if (interveningTouchedRange(baseTokens, buffer.tokens, span.from, span.to)) {
      return { mustConflict: true, expectedText: undefined };
    }
  }
  const previewGenerator = createTokenGenerator();
  const insertTokens = createTokens(previewGenerator, span.insert, "preview");
  const mapped = mapTokenChanges(
    baseTokens,
    buffer.tokens,
    [{ from: span.from, to: span.to, insertTokens }],
    "after",
  );
  return { mustConflict: false, expectedText: tokensToText(mapped.nextTokens) };
}

export function expectationForHistoryAction(
  buffer: BufferModel,
  actorId: string,
  direction: HistoryAction,
): HistoryPrediction {
  return predictHistoryAction(buffer.historyByActor.get(actorId), direction);
}

function getOrCreateActorHistory(
  buffer: BufferModel,
  actorId: string,
  tokensBefore: readonly CharacterToken[],
): ActorHistoryModel {
  let history = buffer.historyByActor.get(actorId);
  if (!history) {
    history = createActorHistory(tokensBefore);
    buffer.historyByActor.set(actorId, history);
  }
  return history;
}

function updateHistoriesAfterCommit(
  buffer: BufferModel,
  event: CommitEvent,
  tokensBefore: readonly CharacterToken[],
  selectionBefore: SelectionRange,
  commitContext: CommitContext,
): void {
  const recordOwn = commitContext.kind !== "edit" || commitContext.recordUndo;
  if (recordOwn) {
    const actorHistory = getOrCreateActorHistory(buffer, event.actorId, tokensBefore);
    if (commitContext.kind === "edit") {
      recordOwnEditOnHistory(actorHistory, buffer.tokenGenerator, event.changes, {
        actorId: event.actorId,
        groupable: commitContext.groupable,
        timestampMs: commitContext.timestampMs,
        selectionBefore,
        selectionAfter: event.humanSelection,
      });
    } else {
      commitHistoryAction(actorHistory, buffer.tokenGenerator, commitContext.kind, {
        actorId: event.actorId,
        timestampMs: commitContext.timestampMs,
        selectionBefore,
        selectionAfter: event.humanSelection,
      });
    }
  }

  for (const [otherActorId, otherHistory] of buffer.historyByActor) {
    if (recordOwn && otherActorId === event.actorId) {
      continue;
    }
    recordRemoteEditOnHistory(otherHistory, buffer.tokenGenerator, event.changes, event.actorId);
  }
}

export function followCommit(
  buffer: BufferModel,
  event: CommitEvent,
  commitContext: CommitContext,
): void {
  requireRule(
    event.rev === buffer.rev + 1,
    () => `Commit rev ${event.rev} was announced after rev ${buffer.rev}.`,
  );
  const undoingActor = commitContext.kind === "edit" ? undefined : commitContext.actorId;
  const tokensBefore = buffer.tokens;
  const selectionBefore = buffer.humanSelection;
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

  const nextTokens = applyTextChangesToTokens(
    buffer.tokenGenerator,
    tokensBefore,
    event.changes,
    event.actorId,
  );
  buffer.text = nextText;
  buffer.tokens = nextTokens;
  buffer.announcedReadOnly = event.readOnly;
  buffer.lastWriterOfEachCharacter = nextWriters;
  buffer.humanSelection = event.humanSelection;
  buffer.rev = event.rev;
  buffer.tokensAtRevision.set(event.rev, [...nextTokens]);
  buffer.tokensAtRevision.delete(event.rev - MAX_REVISIONS_BEHIND - 1);

  updateHistoriesAfterCommit(buffer, event, tokensBefore, selectionBefore, commitContext);

  requireRule(
    Math.max(event.humanSelection.anchor, event.humanSelection.head) <= nextText.length,
    () =>
      `Commit rev ${event.rev} reports the human selection ${JSON.stringify(event.humanSelection)} outside ${quote(nextText)}.`,
  );
}
