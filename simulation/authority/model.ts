import type { AuthorityEvent, StructuredBufferEdit } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { quote, requireRule } from "../engine/rules.ts";
import { MAX_REVISIONS_BEHIND } from "./steps.ts";
import {
  applySpansToText,
  applySpansToTokens,
  buildTokensFromCommits,
  extractSpansFromTokens,
  invertSpans,
  minimalSingleSpan,
  rebaseSpansOverTokens,
  tokensOfText,
  tokensTouchRange,
  type TextSpan,
} from "./text-model.ts";

const WRITER_OF_LOADED_TEXT = "disk";
const UNDO_GROUP_WINDOW_MS = 1_000;

export type HistoryAction = "undo" | "redo";
export type CommitEvent = Extract<AuthorityEvent, { readonly kind: "buffer_committed" }>;

export type CommitContext =
  | { readonly kind: "edit"; readonly groupable: boolean; readonly timestampMs: number }
  | { readonly kind: "history"; readonly actorId: string; readonly direction: HistoryAction }
  | undefined;

interface OwnHistoryEntry {
  readonly kind: "own";
  readonly inverse: readonly TextSpan[];
  readonly afterText: string;
  readonly timestampMs: number;
  readonly groupable: boolean;
  readonly selectionAfterHead: number;
}

interface RemoteHistoryEntry {
  readonly kind: "remote";
  readonly commits: readonly (readonly TextSpan[])[];
}

type ActorHistoryEntry = OwnHistoryEntry | RemoteHistoryEntry;

interface ActorHistory {
  undo: ActorHistoryEntry[];
  redo: ActorHistoryEntry[];
}

export interface BufferModel {
  readonly uri: DocumentUri;
  readonly loadId: string;
  rev: number;
  text: string;
  lastWriterOfEachCharacter: string[];
  humanSelection: { readonly anchor: number; readonly head: number };
  readonly textAtRevision: Map<number, string>;
  readonly changesAtRevision: Map<number, readonly TextSpan[]>;
  readonly historyByActor: Map<string, ActorHistory>;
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
  readonly recoveredFromStore: boolean;
}

export interface HistoryExpectation {
  readonly mustApply: boolean;
  readonly mustNotApply: boolean;
  readonly textOnceApplied: string | undefined;
}

export interface AgentEditExpectation {
  readonly mustConflict: boolean;
  readonly expectedText: string | undefined;
}

export interface DiskSyncObservation {
  readonly textBefore: string;
  readonly savedTextBefore: string | undefined;
  readonly diskText: string;
  readonly textAfter: string;
  readonly dirtyAfter: boolean;
  readonly hasConflictAfter: boolean;
}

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

export function recordFileRead(file: FileModel, bufferText: string, fileText: string): string {
  if (fileText === bufferText) {
    file.savedText = fileText;
    file.fileTextThatRaisedConflict = undefined;
    return bufferText;
  }
  if (fileText === file.savedText) {
    file.fileTextThatRaisedConflict = undefined;
    return bufferText;
  }
  if (bufferText !== file.savedText) {
    file.fileTextThatRaisedConflict = fileText;
    return bufferText;
  }
  file.savedText = fileText;
  file.fileTextThatRaisedConflict = undefined;
  return fileText;
}

export function checkUserDiskSyncRules(observation: DiskSyncObservation): void {
  const { textBefore, savedTextBefore, diskText, textAfter, dirtyAfter, hasConflictAfter } =
    observation;
  const hadUnsavedWork = textBefore !== savedTextBefore;

  if (hadUnsavedWork) {
    requireRule(
      textAfter === textBefore,
      () =>
        `Unsaved text ${quote(textBefore)} must never be replaced by reading ${quote(diskText)}, got ${quote(textAfter)}.`,
    );
    if (diskText !== savedTextBefore && diskText !== textBefore) {
      requireRule(
        hasConflictAfter,
        () =>
          `Reading changed disk text ${quote(diskText)} over unsaved text ${quote(textBefore)} (saved ${quote(savedTextBefore)}) must show a conflict.`,
      );
    }
  } else {
    requireRule(
      textAfter === diskText && !dirtyAfter && !hasConflictAfter,
      () =>
        `A saved buffer must follow disk text ${quote(diskText)} cleanly, got ${quote(textAfter)} (dirty=${dirtyAfter}, conflict=${hasConflictAfter}).`,
    );
  }

  if (diskText === textBefore) {
    requireRule(
      !dirtyAfter && !hasConflictAfter,
      () =>
        `When disk matches the buffer (${quote(textBefore)}), the buffer must be clean with no conflict (dirty=${dirtyAfter}, conflict=${hasConflictAfter}).`,
    );
  }

  if (diskText === savedTextBefore) {
    requireRule(
      !hasConflictAfter,
      () =>
        `When disk matches the last saved text (${quote(savedTextBefore)}), there must be no conflict.`,
    );
  }
}

export function recordOpened(file: FileModel, opened: OpenedBuffer, fileText: string): void {
  const recovered = file.unsavedTextKeptForRecovery;
  file.fileTextThatRaisedConflict = undefined;
  if (recovered === undefined) {
    requireRule(
      opened.content === fileText && !opened.recoveredFromStore,
      () =>
        `A file with no unsaved work to recover must open showing the disk text ${quote(fileText)}, got ${quote(opened.content)} (recovered=${opened.recoveredFromStore}).`,
    );
    file.savedText = fileText;
  } else {
    requireRule(
      opened.content === recovered && opened.recoveredFromStore,
      () =>
        `Unsaved text ${quote(recovered)} should come back after a restart, got ${quote(opened.content)} (recovered=${opened.recoveredFromStore}).`,
    );
    if (file.savedText !== fileText) {
      recordFileRead(file, recovered, fileText);
    }
  }
  file.buffer = {
    uri: opened.uri,
    loadId: opened.loadId,
    rev: opened.rev,
    text: opened.content,
    lastWriterOfEachCharacter: Array.from(opened.content, () => WRITER_OF_LOADED_TEXT),
    humanSelection: { anchor: 0, head: 0 },
    textAtRevision: new Map([[opened.rev, opened.content]]),
    changesAtRevision: new Map(),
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

export function recordReloaded(file: FileModel, fileText: string): void {
  file.savedText = fileText;
  file.fileTextThatRaisedConflict = undefined;
}

function interveningCommitsSince(
  buffer: BufferModel,
  baseRev: number,
): readonly (readonly TextSpan[])[] {
  const commits: (readonly TextSpan[])[] = [];
  for (let rev = baseRev + 1; rev <= buffer.rev; rev++) {
    commits.push(buffer.changesAtRevision.get(rev)!);
  }
  return commits;
}

export function expectedTextAfterHumanEdit(
  buffer: BufferModel,
  baseRev: number,
  change: TextSpan,
): string {
  const baseText = buffer.textAtRevision.get(baseRev)!;
  const tokens = buildTokensFromCommits(baseText, interveningCommitsSince(buffer, baseRev));
  return rebaseSpansOverTokens(tokens, baseText.length, [change], 1).text;
}

export function expectationForAgentEdit(
  buffer: BufferModel,
  baseRev: number,
  edit: StructuredBufferEdit,
): AgentEditExpectation {
  const baseText = buffer.textAtRevision.get(baseRev)!;
  let span: TextSpan;
  if (edit.kind === "match") {
    const normalizedOld = withUnixLineEndings(edit.oldText);
    const matchFrom = baseText.indexOf(normalizedOld);
    span = {
      from: matchFrom,
      to: matchFrom + normalizedOld.length,
      insert: withUnixLineEndings(edit.newText),
    };
  } else {
    span = minimalSingleSpan(baseText, withUnixLineEndings(edit.text));
  }
  const tokens = buildTokensFromCommits(baseText, interveningCommitsSince(buffer, baseRev));
  if (baseRev < buffer.rev && tokensTouchRange(tokens, baseText.length, span.from, span.to)) {
    return { mustConflict: true, expectedText: undefined };
  }
  return {
    mustConflict: false,
    expectedText: rebaseSpansOverTokens(tokens, baseText.length, [span], 1).text,
  };
}

function getActorHistory(buffer: BufferModel, actorId: string): ActorHistory {
  let history = buffer.historyByActor.get(actorId);
  if (!history) {
    history = { undo: [], redo: [] };
    buffer.historyByActor.set(actorId, history);
  }
  return history;
}

function appendRemoteCommitToStack(stack: ActorHistoryEntry[], spans: readonly TextSpan[]): void {
  if (spans.length === 0 || !stack.some((entry) => entry.kind === "own")) {
    return;
  }
  const top = stack[stack.length - 1];
  if (top?.kind === "remote") {
    stack[stack.length - 1] = { kind: "remote", commits: [...top.commits, spans] };
    return;
  }
  stack.push({ kind: "remote", commits: [spans] });
}

function appendRemoteToOtherActors(
  buffer: BufferModel,
  skipActorId: string | undefined,
  spans: readonly TextSpan[],
): void {
  if (spans.length === 0) {
    return;
  }
  for (const [actorId, history] of buffer.historyByActor) {
    if (actorId === skipActorId) {
      continue;
    }
    appendRemoteCommitToStack(history.undo, spans);
    appendRemoteCommitToStack(history.redo, spans);
  }
}

function canMergeOwnEdit(
  top: ActorHistoryEntry | undefined,
  spans: readonly TextSpan[],
  selectionBefore: { readonly anchor: number; readonly head: number },
  timestampMs: number,
  groupable: boolean,
): top is OwnHistoryEntry {
  if (!groupable || top?.kind !== "own" || !top.groupable) {
    return false;
  }
  if (timestampMs - top.timestampMs > UNDO_GROUP_WINDOW_MS || spans.length !== 1) {
    return false;
  }
  const single = spans[0]!;
  return (
    single.from === single.to &&
    single.insert.length > 0 &&
    !single.insert.includes("\n") &&
    selectionBefore.anchor === selectionBefore.head &&
    selectionBefore.head === top.selectionAfterHead &&
    single.from === top.selectionAfterHead
  );
}

function composeInverseSpans(
  afterText: string,
  firstInverse: readonly TextSpan[],
  secondInverse: readonly TextSpan[],
): readonly TextSpan[] {
  const afterFirst = applySpansToTokens(tokensOfText(afterText), firstInverse);
  const afterBoth = applySpansToTokens(afterFirst, secondInverse);
  return extractSpansFromTokens(afterBoth, afterText.length);
}

interface PlannedHistoryPop {
  readonly expectedText: string;
  readonly remainingStack: ActorHistoryEntry[];
}

function planHistoryPop(
  stack: readonly ActorHistoryEntry[],
  currentText: string,
): PlannedHistoryPop | undefined {
  let cursor = stack.length - 1;
  let trailingRemote: RemoteHistoryEntry | undefined;
  if (cursor >= 0 && stack[cursor]!.kind === "remote") {
    trailingRemote = stack[cursor] as RemoteHistoryEntry;
    cursor--;
  }
  const own = cursor >= 0 ? stack[cursor] : undefined;
  if (own?.kind !== "own") {
    return undefined;
  }
  const remainingStack = stack.slice(0, cursor);
  if (!trailingRemote) {
    return {
      expectedText: applySpansToText(currentText, own.inverse),
      remainingStack,
    };
  }
  const remoteTokens = buildTokensFromCommits(own.afterText, trailingRemote.commits);
  const rebased = rebaseSpansOverTokens(remoteTokens, own.afterText.length, own.inverse, -1);
  const inverseTokens = applySpansToTokens(tokensOfText(own.afterText), own.inverse);
  const remoteSpans = extractSpansFromTokens(remoteTokens, own.afterText.length);
  const propagated = rebaseSpansOverTokens(inverseTokens, own.afterText.length, remoteSpans, 1);
  appendRemoteCommitToStack(remainingStack, propagated.mappedSpans);
  return {
    expectedText: rebased.text,
    remainingStack,
  };
}

export function expectationForHistoryAction(
  buffer: BufferModel,
  actorId: string,
  direction: HistoryAction,
): HistoryExpectation {
  const history = buffer.historyByActor.get(actorId);
  const stack = direction === "undo" ? history?.undo : history?.redo;
  const planned = stack ? planHistoryPop(stack, buffer.text) : undefined;
  if (!planned) {
    return { mustApply: false, mustNotApply: true, textOnceApplied: undefined };
  }
  return { mustApply: true, mustNotApply: false, textOnceApplied: planned.expectedText };
}

function recordCommitInActorHistories(
  buffer: BufferModel,
  event: CommitEvent,
  textBefore: string,
  nextText: string,
  selectionBefore: { readonly anchor: number; readonly head: number },
  context: CommitContext,
): void {
  if (context?.kind === "history") {
    const history = getActorHistory(buffer, event.actorId);
    const sourceStack = context.direction === "undo" ? history.undo : history.redo;
    const planned = planHistoryPop(sourceStack, textBefore);
    requireRule(
      planned !== undefined,
      () => `${event.actorId} committed ${context.direction} with nothing on that stack.`,
    );
    const oppositeEntry: OwnHistoryEntry = {
      kind: "own",
      inverse: invertSpans(textBefore, event.changes),
      afterText: nextText,
      timestampMs: 0,
      groupable: false,
      selectionAfterHead: event.humanSelection.head,
    };
    if (context.direction === "undo") {
      history.undo = planned.remainingStack;
      history.redo = [...history.redo, oppositeEntry];
    } else {
      history.undo = [...history.undo, oppositeEntry];
      history.redo = planned.remainingStack;
    }
    appendRemoteToOtherActors(buffer, event.actorId, event.changes);
    return;
  }

  if (event.changes.length === 0) {
    return;
  }

  if (context?.kind !== "edit" || event.actorId === WRITER_OF_LOADED_TEXT) {
    appendRemoteToOtherActors(buffer, undefined, event.changes);
    return;
  }

  const history = getActorHistory(buffer, event.actorId);
  const inverse = invertSpans(textBefore, event.changes);
  const top = history.undo[history.undo.length - 1];
  if (
    canMergeOwnEdit(top, event.changes, selectionBefore, context.timestampMs, context.groupable)
  ) {
    history.undo[history.undo.length - 1] = {
      kind: "own",
      inverse: composeInverseSpans(nextText, inverse, top.inverse),
      afterText: nextText,
      timestampMs: context.timestampMs,
      groupable: true,
      selectionAfterHead: event.humanSelection.head,
    };
  } else {
    history.undo.push({
      kind: "own",
      inverse,
      afterText: nextText,
      timestampMs: context.timestampMs,
      groupable: context.groupable,
      selectionAfterHead: event.humanSelection.head,
    });
  }
  history.redo = [];
  appendRemoteToOtherActors(buffer, event.actorId, event.changes);
}

export function followCommit(
  buffer: BufferModel,
  event: CommitEvent,
  context: CommitContext,
): void {
  requireRule(
    event.rev === buffer.rev + 1,
    () => `Commit rev ${event.rev} was announced after rev ${buffer.rev}.`,
  );
  const undoingActor = context?.kind === "history" ? context.actorId : undefined;
  const textBefore = buffer.text;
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

  buffer.text = nextText;
  buffer.lastWriterOfEachCharacter = nextWriters;
  buffer.rev = event.rev;
  buffer.humanSelection = event.humanSelection;
  buffer.textAtRevision.set(event.rev, nextText);
  buffer.textAtRevision.delete(event.rev - MAX_REVISIONS_BEHIND - 1);
  buffer.changesAtRevision.set(event.rev, event.changes);
  buffer.changesAtRevision.delete(event.rev - MAX_REVISIONS_BEHIND);
  recordCommitInActorHistories(buffer, event, textBefore, nextText, selectionBefore, context);
  requireRule(
    Math.max(event.humanSelection.anchor, event.humanSelection.head) <= nextText.length,
    () =>
      `Commit rev ${event.rev} reports the human selection ${JSON.stringify(event.humanSelection)} outside ${quote(nextText)}.`,
  );
}
