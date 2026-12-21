import { computeMinimalChangeSet } from "../diff/minimal-diff.ts";
import { createChangeSet } from "../text/change-set.ts";
import { detectSaveLineEnding, normalizeLineEndings } from "../text/line-endings.ts";
import { RopeText } from "../text/rope-text.ts";
import type {
  ChangeSet,
  DocumentUri,
  LineEnding,
  SaveLineEnding,
  Text,
  TextChange,
} from "../text/types.ts";
import { clampSelection, createSelection, mapSelection } from "./selection.ts";
import {
  DISK_ACTOR_ID,
  HUMAN_ACTOR_ID,
  type ActorId,
  type ActorSession,
  type DocumentState,
  type EditConflictRegion,
  type EditRequest,
  type EditResult,
  type RevisionCommit,
  type SelectionRange,
} from "./types.ts";
import {
  EMPTY_UNDO_HISTORY,
  popHistoryStep,
  recordOwnUndoEdit,
  recordRemoteUndoEdit,
} from "./undo.ts";

const CONFLICT_CONTEXT_LINES = 2;
const MAX_CONFLICT_LINES = 40;
const MAX_CONFLICT_CHARS = 4_096;
const MAX_STORED_COMMITS = 500;

function clampConflictText(text: string): string {
  if (text.length <= MAX_CONFLICT_CHARS) return text;
  let end = MAX_CONFLICT_CHARS;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return text.slice(0, end);
}

function resolveSaveLineEnding(content: string, lineEnding?: LineEnding): SaveLineEnding {
  if (lineEnding === "crlf") return "crlf";
  if (lineEnding === "lf" || lineEnding === "cr") return "lf";
  return detectSaveLineEnding(content);
}

export function isDirty(state: DocumentState): boolean {
  return !state.text.equals(state.knownFileText);
}

export interface CreateDocumentOptions {
  readonly uri: DocumentUri;
  readonly loadId: string;
  readonly content: string;
  readonly readOnly?: boolean | undefined;
  readonly lineEnding?: LineEnding | undefined;
  readonly hasBom?: boolean | undefined;
  readonly knownFileText?: string | undefined;
  readonly initialRev?: number | undefined;
}

export function createDocumentState(options: CreateDocumentOptions): DocumentState {
  const normalizedContent = normalizeLineEndings(options.content);
  const lineEnding = resolveSaveLineEnding(options.content, options.lineEnding);
  const text = RopeText.of(normalizedContent);
  const rev = options.initialRev ?? 0;
  const knownFileText =
    options.knownFileText !== undefined
      ? RopeText.of(normalizeLineEndings(options.knownFileText))
      : text;

  return {
    uri: options.uri,
    loadId: options.loadId,
    readOnly: options.readOnly ?? false,
    text,
    rev,
    lineEnding,
    hasBom: options.hasBom ?? false,
    knownFileText,
    diskConflict: undefined,
    commits: [],
    sessions: {
      [HUMAN_ACTOR_ID]: {
        actorId: HUMAN_ACTOR_ID,
        selection: createSelection(0, 0),
        history: EMPTY_UNDO_HISTORY,
      },
    },
  };
}

function getOrCreateSession(state: DocumentState, actorId: ActorId): ActorSession {
  const existing = state.sessions[actorId];
  if (existing) {
    return existing;
  }
  return {
    actorId,
    selection: createSelection(0, 0),
    history: EMPTY_UNDO_HISTORY,
  };
}

function validateTextChanges(baseLength: number, changes: readonly TextChange[]): boolean {
  const sorted = [...changes].sort((left, right) => left.from - right.from || left.to - right.to);
  let cursor = 0;
  for (const change of sorted) {
    if (
      !Number.isInteger(change.from) ||
      !Number.isInteger(change.to) ||
      change.from < cursor ||
      change.to < change.from ||
      change.to > baseLength
    ) {
      return false;
    }
    cursor = change.to;
  }
  return true;
}

function findCommitsSince(
  state: DocumentState,
  baseRev: number,
): readonly RevisionCommit[] | undefined {
  if (baseRev === state.rev) {
    return [];
  }
  if (!Number.isInteger(baseRev) || baseRev < 0 || baseRev > state.rev) {
    return undefined;
  }
  const firstStoredRev = state.commits[0]?.rev;
  if (firstStoredRev === undefined || baseRev < firstStoredRev - 1) {
    return undefined;
  }
  return state.commits.filter((commit) => commit.rev > baseRev);
}

function composeCommitChanges(commits: readonly RevisionCommit[]): ChangeSet {
  let composed = commits[0]!.changeSet;
  for (let index = 1; index < commits.length; index++) {
    composed = composed.compose(commits[index]!.changeSet);
  }
  return composed;
}

function buildConflictRegion(
  currentText: Text,
  intervening: ChangeSet,
  changes: readonly TextChange[],
): EditConflictRegion {
  let minOffset = currentText.length;
  let maxOffset = 0;
  for (const change of changes) {
    const mappedFrom = intervening.mapPos(change.from, -1);
    const mappedTo = intervening.mapPos(change.to, 1);
    if (mappedFrom < minOffset) minOffset = mappedFrom;
    if (mappedTo > maxOffset) maxOffset = mappedTo;
  }
  const startLine = Math.max(1, currentText.lineAt(minOffset).number - CONFLICT_CONTEXT_LINES);
  const fullEndLine = Math.min(
    currentText.lines,
    currentText.lineAt(Math.max(minOffset, maxOffset)).number + CONFLICT_CONTEXT_LINES,
  );
  const lineCappedEndLine = Math.min(fullEndLine, startLine + MAX_CONFLICT_LINES - 1);
  const fromOffset = currentText.line(startLine).from;
  const toOffset = currentText.line(lineCappedEndLine).to;
  const rawSlice = currentText.slice(fromOffset, toOffset);
  const clamped = clampConflictText(rawSlice);
  const truncated = lineCappedEndLine < fullEndLine || clamped.length < rawSlice.length;
  const coveredEndLine = currentText.lineAt(fromOffset + clamped.length).number;
  return {
    startLine,
    endLine: coveredEndLine,
    currentText: clamped,
    ...(truncated ? { truncated: true } : {}),
  };
}

function updateSessionsAfterCommit(
  state: DocumentState,
  actorId: ActorId,
  beforeText: Text,
  appliedChangeSet: ChangeSet,
  options: {
    readonly selectionAfter?: SelectionRange | undefined;
    readonly recordUndo: boolean;
    readonly groupable: boolean;
    readonly timestampMs: number;
  },
): Readonly<Record<ActorId, ActorSession>> {
  const nextSessions: Record<ActorId, ActorSession> = {};
  const actorIds = new Set([...Object.keys(state.sessions), actorId]);

  for (const id of actorIds) {
    const session = getOrCreateSession(state, id);
    if (id === actorId) {
      const selectionBefore = session.selection;
      const selectionAfter = options.selectionAfter
        ? clampSelection(options.selectionAfter, appliedChangeSet.newLength)
        : mapSelection(selectionBefore, appliedChangeSet);
      const history = options.recordUndo
        ? recordOwnUndoEdit(session.history, {
            beforeText,
            changeSet: appliedChangeSet,
            selectionBefore,
            selectionAfter,
            timestampMs: options.timestampMs,
            groupable: options.groupable,
          })
        : recordRemoteUndoEdit(session.history, appliedChangeSet);
      nextSessions[id] = { actorId: id, selection: selectionAfter, history };
    } else {
      nextSessions[id] = {
        actorId: id,
        selection: mapSelection(session.selection, appliedChangeSet),
        history: recordRemoteUndoEdit(session.history, appliedChangeSet),
      };
    }
  }
  return nextSessions;
}

function appendCommit(
  commits: readonly RevisionCommit[],
  commit: RevisionCommit,
): readonly RevisionCommit[] {
  const next = [...commits, commit];
  return next.length > MAX_STORED_COMMITS ? next.slice(next.length - MAX_STORED_COMMITS) : next;
}

export function applyEdit(state: DocumentState, request: EditRequest): EditResult {
  if (state.readOnly) {
    return {
      ok: false,
      reason: "read_only",
      currentRev: state.rev,
      message: `Document ${state.uri} is read-only.`,
    };
  }

  const interveningCommits = findCommitsSince(state, request.baseRev);
  if (interveningCommits === undefined) {
    return {
      ok: false,
      reason: "invalid_base_rev",
      currentRev: state.rev,
      message: `Revision ${request.baseRev} is out of range for current revision ${state.rev}.`,
    };
  }

  const baseLength =
    interveningCommits.length > 0 ? interveningCommits[0]!.baseLength : state.text.length;
  if (!validateTextChanges(baseLength, request.changes)) {
    return {
      ok: false,
      reason: "invalid_range",
      currentRev: state.rev,
      message: `Edit ranges are invalid or out of bounds for baseLength ${baseLength}.`,
    };
  }

  const normalizedChanges: TextChange[] = request.changes.map((change) => ({
    from: change.from,
    to: change.to,
    insert: normalizeLineEndings(change.insert),
  }));
  const rawChangeSet = createChangeSet(baseLength, normalizedChanges);
  let appliedChangeSet = rawChangeSet;
  let rebased = false;

  if (interveningCommits.length > 0) {
    const intervening = composeCommitChanges(interveningCommits);
    if (request.mode === "reject-on-overlap") {
      const hasOverlap = normalizedChanges.some((change) =>
        intervening.touchesRange(change.from, change.to),
      );
      if (hasOverlap) {
        return {
          ok: false,
          reason: "conflict",
          currentRev: state.rev,
          message: `Edit against revision ${request.baseRev} overlaps changes made up to revision ${state.rev}.`,
          conflictRegion: buildConflictRegion(state.text, intervening, normalizedChanges),
        };
      }
    }
    appliedChangeSet = rawChangeSet.map(intervening, 1);
    rebased = true;
  }

  const timestampMs = request.timestampMs ?? Date.now();
  const nextText = state.text.apply(appliedChangeSet);
  const nextRev = state.rev + 1;
  const commit: RevisionCommit = {
    rev: nextRev,
    actorId: request.actorId,
    clientEditId: request.clientEditId,
    changeSet: appliedChangeSet,
    inverse: appliedChangeSet.invert(state.text),
    changes: appliedChangeSet.toChanges(),
    baseLength: state.text.length,
    newLength: nextText.length,
    timestampMs,
  };

  const nextSessions = updateSessionsAfterCommit(
    state,
    request.actorId,
    state.text,
    appliedChangeSet,
    {
      selectionAfter: request.selectionAfter,
      recordUndo: request.recordUndo ?? true,
      groupable: request.groupable ?? false,
      timestampMs,
    },
  );

  const nextState: DocumentState = {
    ...state,
    text: nextText,
    rev: nextRev,
    commits: appendCommit(state.commits, commit),
    sessions: nextSessions,
  };

  return { ok: true, state: nextState, commit, rebased };
}

export type DiskUpdateOutcome =
  | { readonly kind: "unchanged"; readonly state: DocumentState }
  | {
      readonly kind: "applied";
      readonly state: DocumentState;
      readonly commit: RevisionCommit;
    }
  | { readonly kind: "conflict"; readonly state: DocumentState };

export interface DiskUpdateOptions {
  readonly hasBom?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
}

function resolveDiskFormat(
  state: DocumentState,
  rawDiskContent: string,
  options?: DiskUpdateOptions,
): {
  readonly hasBom: boolean;
  readonly lineEnding: SaveLineEnding;
  readonly readOnly: boolean;
  readonly formatUnchanged: boolean;
} {
  const hasBom = options?.hasBom ?? state.hasBom;
  const readOnly = options?.readOnly ?? state.readOnly;
  const lineEnding = /[\r\n]/.test(rawDiskContent)
    ? detectSaveLineEnding(rawDiskContent)
    : state.lineEnding;
  return {
    hasBom,
    lineEnding,
    readOnly,
    formatUnchanged: hasBom === state.hasBom && lineEnding === state.lineEnding,
  };
}

export function applyDiskUpdate(
  state: DocumentState,
  rawDiskContent: string,
  timestampMs: number = Date.now(),
  options?: DiskUpdateOptions,
): DiskUpdateOutcome {
  const normalizedDisk = normalizeLineEndings(rawDiskContent);
  const currentContent = state.text.toString();
  const format = resolveDiskFormat(state, rawDiskContent, options);

  if (normalizedDisk === currentContent) {
    if (
      !isDirty(state) &&
      state.diskConflict === undefined &&
      format.formatUnchanged &&
      format.readOnly === state.readOnly
    ) {
      return { kind: "unchanged", state };
    }
    return {
      kind: "unchanged",
      state: {
        ...state,
        readOnly: format.readOnly,
        lineEnding: format.lineEnding,
        hasBom: format.hasBom,
        knownFileText: state.text,
        diskConflict: undefined,
      },
    };
  }

  if (normalizedDisk === state.knownFileText.toString()) {
    if (state.diskConflict === undefined && format.formatUnchanged) {
      return { kind: "unchanged", state };
    }
    return {
      kind: "unchanged",
      state: {
        ...state,
        lineEnding: format.lineEnding,
        hasBom: format.hasBom,
        diskConflict: undefined,
      },
    };
  }

  if (isDirty(state)) {
    return {
      kind: "conflict",
      state: {
        ...state,
        diskConflict: {
          diskContent: normalizedDisk,
          detectedAtMs: timestampMs,
          readOnly: format.readOnly,
        },
      },
    };
  }

  const diffChangeSet = computeMinimalChangeSet(state.text, normalizedDisk);
  const editResult = applyEdit(state.readOnly ? { ...state, readOnly: false } : state, {
    actorId: DISK_ACTOR_ID,
    baseRev: state.rev,
    changes: diffChangeSet.toChanges(),
    mode: "rebase",
    recordUndo: false,
    timestampMs,
  });

  if (!editResult.ok) {
    return { kind: "unchanged", state };
  }

  const nextState: DocumentState = {
    ...editResult.state,
    readOnly: format.readOnly,
    lineEnding: format.lineEnding,
    hasBom: format.hasBom,
    knownFileText: editResult.state.text,
    diskConflict: undefined,
  };
  return { kind: "applied", state: nextState, commit: editResult.commit };
}

export type UndoRedoOutcome =
  | { readonly ok: false; readonly state: DocumentState }
  | {
      readonly ok: true;
      readonly state: DocumentState;
      readonly commit: RevisionCommit;
      readonly selection: SelectionRange;
    };

function applyHistoryDirection(
  state: DocumentState,
  actorId: ActorId,
  direction: "undo" | "redo",
  timestampMs: number,
): UndoRedoOutcome {
  if (state.readOnly) {
    return { ok: false, state };
  }
  const session = state.sessions[actorId];
  if (!session) {
    return { ok: false, state };
  }
  const sourceStack = direction === "undo" ? session.history.undo : session.history.redo;
  const popped = popHistoryStep(sourceStack);
  if (!popped) {
    return { ok: false, state };
  }

  const beforeText = state.text;
  const nextText = beforeText.apply(popped.appliedChangeSet);
  const nextRev = state.rev + 1;
  const inverseChangeSet = popped.appliedChangeSet.invert(beforeText);
  const commit: RevisionCommit = {
    rev: nextRev,
    actorId,
    changeSet: popped.appliedChangeSet,
    inverse: inverseChangeSet,
    changes: popped.appliedChangeSet.toChanges(),
    baseLength: beforeText.length,
    newLength: nextText.length,
    timestampMs,
  };

  const oppositeEntry = {
    kind: "own" as const,
    inverse: inverseChangeSet,
    selectionBefore: clampSelection(popped.selectionBefore, beforeText.length),
    selectionAfter: clampSelection(popped.selectionAfter, nextText.length),
    timestampMs,
    groupable: false,
  };

  const nextHistory =
    direction === "undo"
      ? { undo: popped.remainingStack, redo: [...session.history.redo, oppositeEntry] }
      : { undo: [...session.history.undo, oppositeEntry], redo: popped.remainingStack };

  const nextSessions: Record<ActorId, ActorSession> = {};
  for (const [id, existingSession] of Object.entries(state.sessions)) {
    if (id === actorId) {
      nextSessions[id] = {
        actorId: id,
        selection: clampSelection(popped.selectionAfter, nextText.length),
        history: nextHistory,
      };
    } else {
      nextSessions[id] = {
        actorId: id,
        selection: mapSelection(existingSession.selection, popped.appliedChangeSet),
        history: recordRemoteUndoEdit(existingSession.history, popped.appliedChangeSet),
      };
    }
  }

  const nextState: DocumentState = {
    ...state,
    text: nextText,
    rev: nextRev,
    commits: appendCommit(state.commits, commit),
    sessions: nextSessions,
  };
  return {
    ok: true,
    state: nextState,
    commit,
    selection: nextSessions[actorId]!.selection,
  };
}

export function undoActor(
  state: DocumentState,
  actorId: ActorId,
  timestampMs: number = Date.now(),
): UndoRedoOutcome {
  return applyHistoryDirection(state, actorId, "undo", timestampMs);
}

export function redoActor(
  state: DocumentState,
  actorId: ActorId,
  timestampMs: number = Date.now(),
): UndoRedoOutcome {
  return applyHistoryDirection(state, actorId, "redo", timestampMs);
}

export function updateActorSelection(
  state: DocumentState,
  actorId: ActorId,
  selection: SelectionRange,
): DocumentState {
  const existing = getOrCreateSession(state, actorId);
  const clamped = clampSelection(selection, state.text.length);
  return {
    ...state,
    sessions: {
      ...state.sessions,
      [actorId]: {
        ...existing,
        selection: clamped,
      },
    },
  };
}

export function markDocumentSaved(state: DocumentState): DocumentState {
  return markDocumentSavedAt(state, state.text);
}

export function markDocumentSavedAt(state: DocumentState, savedText: Text): DocumentState {
  return {
    ...state,
    knownFileText: savedText,
    diskConflict: undefined,
  };
}

export function replaceTextWithDiskContent(
  state: DocumentState,
  rawDiskContent: string,
  timestampMs: number = Date.now(),
  options?: DiskUpdateOptions,
): DiskUpdateOutcome {
  const asIfCurrentTextWereSaved: DocumentState = {
    ...state,
    knownFileText: state.text,
    diskConflict: undefined,
  };
  return applyDiskUpdate(asIfCurrentTextWereSaved, rawDiskContent, timestampMs, options);
}

export function resolveDiskConflictReload(
  state: DocumentState,
  timestampMs: number = Date.now(),
): DiskUpdateOutcome {
  if (!state.diskConflict) {
    return { kind: "unchanged", state };
  }
  return replaceTextWithDiskContent(state, state.diskConflict.diskContent, timestampMs, {
    readOnly: state.diskConflict.readOnly,
  });
}

export function reconstructTextAtRev(state: DocumentState, targetRev: number): Text | undefined {
  const commitsSince = findCommitsSince(state, targetRev);
  if (commitsSince === undefined) {
    return undefined;
  }
  let reconstructed = state.text;
  for (let index = commitsSince.length - 1; index >= 0; index--) {
    reconstructed = reconstructed.apply(commitsSince[index]!.inverse);
  }
  return reconstructed;
}

export function resolveDiskConflictKeepBuffer(state: DocumentState): DocumentState {
  if (!state.diskConflict) {
    return state;
  }
  return {
    ...state,
    knownFileText: RopeText.of(state.diskConflict.diskContent),
    diskConflict: undefined,
  };
}
