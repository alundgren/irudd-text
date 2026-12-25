import type { SelectionRange, TextChange } from "@irudd-text/core";
import {
  applyTextChangesToTokens,
  diffTokenSequences,
  mapTokenChanges,
  tokensToText,
  type CharacterToken,
  type TokenGenerator,
} from "./token-model.ts";

const MAX_OWN_UNDO_ENTRIES = 200;
const UNDO_GROUP_WINDOW_MS = 1_000;

export type HistoryDirection = "undo" | "redo";

interface HistoryFrame {
  readonly beforeTokens: readonly CharacterToken[];
  readonly afterTokens: readonly CharacterToken[];
  readonly groupable: boolean;
  readonly timestampMs: number;
  readonly selectionBefore: SelectionRange;
  readonly selectionAfter: SelectionRange;
  readonly remoteAfter: boolean;
}

export interface ActorHistoryModel {
  undoTokens: CharacterToken[];
  redoTokens: CharacterToken[];
  undoStack: HistoryFrame[];
  redoStack: HistoryFrame[];
}

export interface HistoryPrediction {
  readonly mustApply: boolean;
  readonly expectedText: string | undefined;
}

export interface OwnEditHistoryContext {
  readonly actorId: string;
  readonly groupable: boolean;
  readonly timestampMs: number;
  readonly selectionBefore: SelectionRange;
  readonly selectionAfter: SelectionRange;
}

export function createActorHistory(initialTokens: readonly CharacterToken[]): ActorHistoryModel {
  return {
    undoTokens: [...initialTokens],
    redoTokens: [...initialTokens],
    undoStack: [],
    redoStack: [],
  };
}

function isEmptyChangeList(changes: readonly TextChange[]): boolean {
  return changes.every((change) => change.from === change.to && change.insert.length === 0);
}

function markTopFrameRemoteAfter(stack: HistoryFrame[]): void {
  const topIndex = stack.length - 1;
  if (topIndex < 0) {
    return;
  }
  const top = stack[topIndex]!;
  if (!top.remoteAfter) {
    stack[topIndex] = { ...top, remoteAfter: true };
  }
}

function sameTokenIdSequence(
  left: readonly CharacterToken[],
  right: readonly CharacterToken[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index++) {
    if (left[index]!.id !== right[index]!.id) {
      return false;
    }
  }
  return true;
}

function canMergeWithTopUndo(
  history: ActorHistoryModel,
  changes: readonly TextChange[],
  context: OwnEditHistoryContext,
): boolean {
  const top = history.undoStack[history.undoStack.length - 1];
  if (!top || !context.groupable || !top.groupable || top.remoteAfter) {
    return false;
  }
  if (context.timestampMs - top.timestampMs > UNDO_GROUP_WINDOW_MS) {
    return false;
  }
  if (changes.length !== 1) {
    return false;
  }
  const single = changes[0]!;
  return (
    single.from === single.to &&
    single.insert.length > 0 &&
    !single.insert.includes("\n") &&
    context.selectionBefore.anchor === context.selectionBefore.head &&
    context.selectionBefore.head === top.selectionAfter.head &&
    single.from === top.selectionAfter.head
  );
}

export function recordOwnEditOnHistory(
  history: ActorHistoryModel,
  generator: TokenGenerator,
  changes: readonly TextChange[],
  context: OwnEditHistoryContext,
): void {
  if (isEmptyChangeList(changes)) {
    return;
  }
  const beforeTokens = history.undoTokens;
  const afterTokens = applyTextChangesToTokens(generator, beforeTokens, changes, context.actorId);
  history.undoTokens = afterTokens;
  history.redoTokens = [...afterTokens];
  history.redoStack = [];

  if (canMergeWithTopUndo(history, changes, context)) {
    const top = history.undoStack[history.undoStack.length - 1]!;
    history.undoStack[history.undoStack.length - 1] = {
      beforeTokens: top.beforeTokens,
      afterTokens,
      groupable: true,
      timestampMs: context.timestampMs,
      selectionBefore: top.selectionBefore,
      selectionAfter: context.selectionAfter,
      remoteAfter: false,
    };
    return;
  }

  history.undoStack.push({
    beforeTokens,
    afterTokens,
    groupable: context.groupable,
    timestampMs: context.timestampMs,
    selectionBefore: context.selectionBefore,
    selectionAfter: context.selectionAfter,
    remoteAfter: false,
  });
  if (history.undoStack.length > MAX_OWN_UNDO_ENTRIES) {
    history.undoStack.shift();
  }
}

export function recordRemoteEditOnHistory(
  history: ActorHistoryModel,
  generator: TokenGenerator,
  changes: readonly TextChange[],
  writer: string,
): void {
  if (isEmptyChangeList(changes)) {
    return;
  }
  history.undoTokens = applyTextChangesToTokens(generator, history.undoTokens, changes, writer);
  history.redoTokens = applyTextChangesToTokens(generator, history.redoTokens, changes, writer);
  markTopFrameRemoteAfter(history.undoStack);
}

function sourceStackOf(
  history: ActorHistoryModel,
  direction: HistoryDirection,
): { readonly stack: HistoryFrame[]; readonly tokens: CharacterToken[] } {
  return direction === "undo"
    ? { stack: history.undoStack, tokens: history.undoTokens }
    : { stack: history.redoStack, tokens: history.redoTokens };
}

export function predictHistoryAction(
  history: ActorHistoryModel | undefined,
  direction: HistoryDirection,
): HistoryPrediction {
  if (!history) {
    return { mustApply: false, expectedText: undefined };
  }
  const { stack, tokens } = sourceStackOf(history, direction);
  const top = stack[stack.length - 1];
  if (!top) {
    return { mustApply: false, expectedText: undefined };
  }
  const inverseChanges = diffTokenSequences(top.afterTokens, top.beforeTokens);
  const mapped = mapTokenChanges(top.afterTokens, tokens, inverseChanges, "before");
  return {
    mustApply: true,
    expectedText: tokensToText(mapped.nextTokens),
  };
}

export function commitHistoryAction(
  history: ActorHistoryModel,
  generator: TokenGenerator,
  direction: HistoryDirection,
  context: {
    readonly actorId: string;
    readonly timestampMs: number;
    readonly selectionBefore: SelectionRange;
    readonly selectionAfter: SelectionRange;
  },
): void {
  const { stack: sourceStack, tokens: sourceTokens } = sourceStackOf(history, direction);
  const top = sourceStack.pop();
  if (!top) {
    return;
  }
  const inverseChanges = diffTokenSequences(top.afterTokens, top.beforeTokens);
  const mapped = mapTokenChanges(top.afterTokens, sourceTokens, inverseChanges, "before");

  if (direction === "undo") {
    history.undoTokens = mapped.nextTokens;
    if (top.remoteAfter && !sameTokenIdSequence(mapped.nextTokens, top.beforeTokens)) {
      markTopFrameRemoteAfter(history.undoStack);
    }
    const redoBefore = history.redoTokens;
    const redoAfter = applyTextChangesToTokens(
      generator,
      redoBefore,
      mapped.appliedChanges,
      context.actorId,
    );
    history.redoTokens = redoAfter;
    history.redoStack.push({
      beforeTokens: redoBefore,
      afterTokens: redoAfter,
      groupable: false,
      timestampMs: context.timestampMs,
      selectionBefore: context.selectionBefore,
      selectionAfter: context.selectionAfter,
      remoteAfter: false,
    });
    return;
  }

  history.redoTokens = mapped.nextTokens;
  const undoBefore = history.undoTokens;
  const undoAfter = applyTextChangesToTokens(
    generator,
    undoBefore,
    mapped.appliedChanges,
    context.actorId,
  );
  history.undoTokens = undoAfter;
  history.undoStack.push({
    beforeTokens: undoBefore,
    afterTokens: undoAfter,
    groupable: false,
    timestampMs: context.timestampMs,
    selectionBefore: context.selectionBefore,
    selectionAfter: context.selectionAfter,
    remoteAfter: false,
  });
}
