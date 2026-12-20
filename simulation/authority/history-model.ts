import { quote, requireRule } from "../engine/rules.ts";
import { requireTextSitsBetweenItsOldNeighbours, startOfUnbrokenRun } from "./edit-model.ts";
import {
  idsOf,
  textOf,
  type ActorHistory,
  type BufferModel,
  type Character,
  type CommitFootprint,
  type HistoryAction,
  type ReversibleStep,
} from "./model.ts";

function historyOf(buffer: BufferModel, actorId: string): ActorHistory {
  const existing = buffer.histories.get(actorId);
  if (existing) {
    return existing;
  }
  const created: ActorHistory = { undoable: [], redoable: [], olderUndoableStepsUnknown: false };
  buffer.histories.set(actorId, created);
  return created;
}

function stepFrom(
  commit: CommitFootprint,
  typing: { readonly mayBelongToPreviousStep: boolean; readonly acceptsMoreTyping: boolean },
): ReversibleStep {
  return {
    rev: commit.rev,
    textBefore: commit.textBefore,
    charactersBefore: commit.charactersBefore,
    removedPieces: commit.removedPieces,
    insertedIds: commit.insertedIds,
    ...typing,
  };
}

export function recordOwnEdit(
  buffer: BufferModel,
  actorId: string,
  typedInOneGoWithEarlierText: boolean,
): void {
  const commit = buffer.latestCommit;
  if (!commit || commit.actorId !== actorId || commit.rev !== buffer.rev) {
    return;
  }
  if (commit.removedPieces.length === 0 && commit.insertedIds.length === 0) {
    return;
  }
  const insertedText = textOfIds(buffer.characters, commit.insertedIds);
  const isPlainTyping = commit.removedPieces.length === 0 && !insertedText.includes("\n");
  const history = historyOf(buffer, actorId);
  history.undoable.push(
    stepFrom(commit, {
      mayBelongToPreviousStep: typedInOneGoWithEarlierText && isPlainTyping,
      acceptsMoreTyping: typedInOneGoWithEarlierText,
    }),
  );
  history.redoable = [];
}

function textOfIds(characters: readonly Character[], ids: readonly number[]): string {
  const wanted = new Set(ids);
  return textOf(characters.filter((character) => wanted.has(character.id)));
}

export function historyActionMustApply(
  buffer: BufferModel,
  actorId: string,
  direction: HistoryAction,
): boolean | undefined {
  const history = buffer.histories.get(actorId);
  const steps = direction === "undo" ? history?.undoable : history?.redoable;
  if (steps !== undefined && steps.length > 0) {
    return true;
  }
  return direction === "undo" && history?.olderUndoableStepsUnknown ? undefined : false;
}

function inAscendingOrder(ids: readonly number[]): number[] {
  return [...ids].sort((left, right) => left - right);
}

function whyCommitDoesNotReverse(
  buffer: BufferModel,
  direction: HistoryAction,
  commit: CommitFootprint,
  steps: readonly ReversibleStep[],
): string | undefined {
  const aliveBefore = new Set(idsOf(commit.charactersBefore));
  const mustGo = steps.flatMap((step) => step.insertedIds.filter((id) => aliveBefore.has(id)));
  const removed = commit.removedPieces.flatMap((piece) => idsOf(piece.characters));
  if (inAscendingOrder(removed).join() !== inAscendingOrder(mustGo).join()) {
    return `${direction} by ${commit.actorId} had to take ${quote(textOfIds(commit.charactersBefore, mustGo))} out of ${quote(commit.textBefore)} and nothing else. It took out ${quote(textOfIds(commit.charactersBefore, removed))}, leaving ${quote(buffer.text)}.`;
  }
  const mustComeBack = steps
    .flatMap((step) => step.removedPieces.map((piece) => textOf(piece.characters)))
    .join("");
  const cameBack = textOfIds(buffer.characters, commit.insertedIds);
  if (cameBack !== mustComeBack) {
    return `${direction} by ${commit.actorId} had to bring back ${quote(mustComeBack)}. It brought back ${quote(cameBack)}, leaving ${quote(buffer.text)}.`;
  }
  return undefined;
}

function latestStepsTypedInOneGo(steps: readonly ReversibleStep[]): ReversibleStep[][] {
  const groupings: ReversibleStep[][] = [];
  for (let count = 1; count <= steps.length; count++) {
    const grouping = steps.slice(-count);
    groupings.push(grouping);
    const stepBefore = steps.at(-count - 1);
    if (!grouping[0]!.mayBelongToPreviousStep || stepBefore?.acceptsMoreTyping !== true) {
      break;
    }
  }
  return groupings;
}

function takeStepsThatWereReversed(
  buffer: BufferModel,
  history: ActorHistory,
  direction: HistoryAction,
  commit: CommitFootprint,
): ReversibleStep[] {
  const steps = direction === "undo" ? history.undoable : history.redoable;
  if (steps.length === 0) {
    return [];
  }
  const groupings = latestStepsTypedInOneGo(steps);
  const reversedGroupings = groupings.filter(
    (grouping) => whyCommitDoesNotReverse(buffer, direction, commit, grouping) === undefined,
  );
  const reversed = reversedGroupings[0];
  requireRule(reversed !== undefined, () => {
    const why = whyCommitDoesNotReverse(buffer, direction, commit, groupings[0]!)!;
    return groupings.length === 1
      ? why
      : `${why} Taking back the typing before it in the same go would not explain it either.`;
  });
  if (reversedGroupings.length > 1) {
    steps.length = 0;
    history.olderUndoableStepsUnknown = true;
  } else {
    steps.length -= reversed.length;
  }
  return reversed;
}

function requirePiecesCameBackInPlace(
  buffer: BufferModel,
  commit: CommitFootprint,
  step: ReversibleStep,
): void {
  let alreadyPlaced = 0;
  for (const piece of step.removedPieces) {
    const ids = commit.insertedIds.slice(alreadyPlaced, alreadyPlaced + piece.characters.length);
    alreadyPlaced += piece.characters.length;
    const start = startOfUnbrokenRun(buffer.characters, ids);
    requireRule(
      start !== undefined,
      () =>
        `${quote(textOf(piece.characters))} had to come back in one piece. The buffer holds ${quote(buffer.text)}.`,
    );
    requireTextSitsBetweenItsOldNeighbours(
      `${quote(textOf(piece.characters))} brought back by ${commit.actorId}`,
      buffer.characters,
      { start, length: ids.length },
      { text: step.charactersBefore, from: piece.from, to: piece.to },
    );
  }
}

function requireStepsWereReversedInPlace(
  buffer: BufferModel,
  direction: HistoryAction,
  commit: CommitFootprint,
  reversed: readonly ReversibleStep[],
): void {
  const nothingElseHappenedSince = reversed.every(
    (step, index) => step.rev === commit.rev - reversed.length + index,
  );
  requireRule(
    !nothingElseHappenedSince || buffer.text === reversed[0]!.textBefore,
    () =>
      `${direction} by ${commit.actorId} right after their own change had to bring back ${quote(reversed[0]!.textBefore)}, got ${quote(buffer.text)}.`,
  );
  requirePiecesCameBackInPlace(buffer, commit, reversed[0]!);
}

export function recordHistoryAction(
  buffer: BufferModel,
  actorId: string,
  direction: HistoryAction,
): void {
  const commit = buffer.latestCommit;
  requireRule(
    commit !== undefined && commit.actorId === actorId && commit.rev === buffer.rev,
    () => `${direction} by ${actorId} reported a change and no commit of theirs was announced.`,
  );
  const history = historyOf(buffer, actorId);
  const reversed = takeStepsThatWereReversed(buffer, history, direction, commit);
  if (reversed.length > 0) {
    requireStepsWereReversedInPlace(buffer, direction, commit, reversed);
    const removedOnce = reversed.flatMap((step) =>
      step.removedPieces.flatMap((piece) => idsOf(piece.characters)),
    );
    const cameBackAs = new Map(removedOnce.map((id, index) => [id, commit.insertedIds[index]!]));
    for (const step of [...history.undoable, ...history.redoable]) {
      step.insertedIds = step.insertedIds.map((id) => cameBackAs.get(id) ?? id);
    }
  }
  const reversal = stepFrom(commit, { mayBelongToPreviousStep: false, acceptsMoreTyping: false });
  (direction === "undo" ? history.redoable : history.undoable).push(reversal);
}
