import type { ChangeSet, Text } from "../text/types.ts";
import { mapSelection } from "./selection.ts";
import type { OwnUndoEntry, SelectionRange, UndoHistory, UndoStackEntry } from "./types.ts";

const MAX_OWN_UNDO_ENTRIES = 200;
const UNDO_GROUP_WINDOW_MS = 1_000;

export const EMPTY_UNDO_HISTORY: UndoHistory = {
  undo: [],
  redo: [],
};

function hasOwnEntry(stack: readonly UndoStackEntry[]): boolean {
  return stack.some((entry) => entry.kind === "own");
}

function appendRemoteToStack(
  stack: readonly UndoStackEntry[],
  remoteChangeSet: ChangeSet,
): readonly UndoStackEntry[] {
  if (remoteChangeSet.empty || !hasOwnEntry(stack)) {
    return stack;
  }
  const top = stack[stack.length - 1];
  if (top?.kind === "remote") {
    return [
      ...stack.slice(0, -1),
      { kind: "remote", changeSet: top.changeSet.compose(remoteChangeSet) },
    ];
  }
  return [...stack, { kind: "remote", changeSet: remoteChangeSet }];
}

function trimUndoStack(stack: readonly UndoStackEntry[]): readonly UndoStackEntry[] {
  let ownCount = 0;
  for (const entry of stack) {
    if (entry.kind === "own") {
      ownCount++;
    }
  }
  if (ownCount <= MAX_OWN_UNDO_ENTRIES) {
    return stack;
  }

  let toDrop = ownCount - MAX_OWN_UNDO_ENTRIES;
  let startIndex = 0;
  while (startIndex < stack.length && toDrop > 0) {
    if (stack[startIndex]!.kind === "own") {
      toDrop--;
    }
    startIndex++;
  }
  while (startIndex < stack.length && stack[startIndex]!.kind === "remote") {
    startIndex++;
  }
  return stack.slice(startIndex);
}

function canMergeWithPreviousEntry(
  previous: UndoStackEntry | undefined,
  changeSet: ChangeSet,
  selectionBefore: SelectionRange,
  timestampMs: number,
  groupable: boolean,
): previous is OwnUndoEntry {
  if (!groupable || previous?.kind !== "own" || !previous.groupable) {
    return false;
  }
  if (timestampMs - previous.timestampMs > UNDO_GROUP_WINDOW_MS) {
    return false;
  }
  const changes = changeSet.toChanges();
  if (changes.length !== 1) {
    return false;
  }
  const singleChange = changes[0]!;
  const isContiguousInsert =
    singleChange.from === singleChange.to &&
    singleChange.insert.length > 0 &&
    !singleChange.insert.includes("\n") &&
    selectionBefore.anchor === selectionBefore.head &&
    selectionBefore.head === previous.selectionAfter.head &&
    singleChange.from === previous.selectionAfter.head;
  return isContiguousInsert;
}

export function recordOwnUndoEdit(
  history: UndoHistory,
  options: {
    readonly beforeText: Text;
    readonly changeSet: ChangeSet;
    readonly selectionBefore: SelectionRange;
    readonly selectionAfter: SelectionRange;
    readonly timestampMs: number;
    readonly groupable: boolean;
  },
): UndoHistory {
  if (options.changeSet.empty) {
    return history;
  }
  const inverse = options.changeSet.invert(options.beforeText);
  const top = history.undo[history.undo.length - 1];

  if (
    canMergeWithPreviousEntry(
      top,
      options.changeSet,
      options.selectionBefore,
      options.timestampMs,
      options.groupable,
    )
  ) {
    const mergedEntry: OwnUndoEntry = {
      kind: "own",
      inverse: inverse.compose(top.inverse),
      selectionBefore: top.selectionBefore,
      selectionAfter: options.selectionAfter,
      timestampMs: options.timestampMs,
      groupable: true,
    };
    return {
      undo: [...history.undo.slice(0, -1), mergedEntry],
      redo: [],
    };
  }

  const nextEntry: OwnUndoEntry = {
    kind: "own",
    inverse,
    selectionBefore: options.selectionBefore,
    selectionAfter: options.selectionAfter,
    timestampMs: options.timestampMs,
    groupable: options.groupable,
  };
  return {
    undo: trimUndoStack([...history.undo, nextEntry]),
    redo: [],
  };
}

export function recordRemoteUndoEdit(
  history: UndoHistory,
  remoteChangeSet: ChangeSet,
): UndoHistory {
  if (remoteChangeSet.empty) {
    return history;
  }
  return {
    undo: appendRemoteToStack(history.undo, remoteChangeSet),
    redo: appendRemoteToStack(history.redo, remoteChangeSet),
  };
}

export interface PoppedUndoStep {
  readonly appliedChangeSet: ChangeSet;
  readonly selectionBefore: SelectionRange;
  readonly selectionAfter: SelectionRange;
  readonly remainingStack: readonly UndoStackEntry[];
}

export function popHistoryStep(stack: readonly UndoStackEntry[]): PoppedUndoStep | undefined {
  if (stack.length === 0) {
    return undefined;
  }
  let cursor = stack.length - 1;
  let trailingRemote: ChangeSet | undefined;
  if (stack[cursor]!.kind === "remote") {
    trailingRemote = (stack[cursor] as { readonly kind: "remote"; readonly changeSet: ChangeSet })
      .changeSet;
    cursor--;
  }
  const entry = stack[cursor];
  if (entry?.kind !== "own") {
    return undefined;
  }

  let remainingStack: readonly UndoStackEntry[] = stack.slice(0, cursor);
  if (!trailingRemote) {
    return {
      appliedChangeSet: entry.inverse,
      selectionBefore: entry.selectionAfter,
      selectionAfter: entry.selectionBefore,
      remainingStack,
    };
  }

  const appliedChangeSet = entry.inverse.map(trailingRemote, -1);
  const propagatedRemote = trailingRemote.map(entry.inverse, 1);
  remainingStack = appendRemoteToStack(remainingStack, propagatedRemote);

  return {
    appliedChangeSet,
    selectionBefore: mapSelection(entry.selectionAfter, trailingRemote),
    selectionAfter: mapSelection(entry.selectionBefore, propagatedRemote),
    remainingStack,
  };
}
