import { createChangeSet } from "../text/change-set.ts";
import { normalizeLineEndings } from "../text/line-endings.ts";
import { RopeText } from "../text/rope-text.ts";
import type { ChangeSet, Text, TextChange } from "../text/types.ts";
import { clampSelection, createSelection, mapSelection } from "../state/selection.ts";
import type { RevisionCommit, SelectionRange } from "../state/types.ts";

export interface InFlightLocalEdit {
  readonly clientEditId: string;
  readonly baseRev: number;
  readonly changeSet: ChangeSet;
}

export interface OutboundLocalEdit {
  readonly clientEditId: string;
  readonly baseRev: number;
  readonly changes: readonly TextChange[];
}

export type PendingReplicaItem =
  | { readonly kind: "edit"; readonly changeSet: ChangeSet }
  | { readonly kind: "barrier"; readonly barrierId: string };

export interface OptimisticReplica {
  readonly baseRev: number;
  readonly baseText: Text;
  readonly displayText: Text;
  readonly inFlight: InFlightLocalEdit | undefined;
  readonly pending: readonly PendingReplicaItem[];
  readonly selection: SelectionRange;
}

function hasPendingEdit(pending: readonly PendingReplicaItem[]): boolean {
  return pending.some((item) => item.kind === "edit");
}

function sameChangeSet(left: ChangeSet, right: ChangeSet): boolean {
  if (left === right) {
    return true;
  }
  if (left.baseLength !== right.baseLength || left.newLength !== right.newLength) {
    return false;
  }
  const leftChanges = left.toChanges();
  const rightChanges = right.toChanges();
  if (leftChanges.length !== rightChanges.length) {
    return false;
  }
  for (let index = 0; index < leftChanges.length; index++) {
    const leftChange = leftChanges[index]!;
    const rightChange = rightChanges[index]!;
    if (
      leftChange.from !== rightChange.from ||
      leftChange.to !== rightChange.to ||
      leftChange.insert !== rightChange.insert
    ) {
      return false;
    }
  }
  return true;
}

function applyPendingEdits(text: Text, pending: readonly PendingReplicaItem[]): Text {
  let result = text;
  for (const item of pending) {
    if (item.kind === "edit") {
      result = result.apply(item.changeSet);
    }
  }
  return result;
}

export function createOptimisticReplica(
  content: string,
  rev: number,
  selection: SelectionRange = createSelection(0, 0),
): OptimisticReplica {
  const text = RopeText.of(normalizeLineEndings(content));
  return {
    baseRev: rev,
    baseText: text,
    displayText: text,
    inFlight: undefined,
    pending: [],
    selection: clampSelection(selection, text.length),
  };
}

export function applyLocalReplicaEdit(
  replica: OptimisticReplica,
  options: {
    readonly changes: readonly TextChange[];
    readonly selectionAfter?: SelectionRange | undefined;
  },
): { readonly replica: OptimisticReplica; readonly changeSet: ChangeSet } {
  const normalizedChanges = options.changes.map((change) => ({
    from: change.from,
    to: change.to,
    insert: normalizeLineEndings(change.insert),
  }));
  const changeSet = createChangeSet(replica.displayText.length, normalizedChanges);
  const nextDisplay = replica.displayText.apply(changeSet);
  const nextSelection = options.selectionAfter
    ? clampSelection(options.selectionAfter, nextDisplay.length)
    : mapSelection(replica.selection, changeSet);
  const nextPending = [...replica.pending];
  const last = nextPending[nextPending.length - 1];
  if (last?.kind === "edit") {
    const merged = last.changeSet.compose(changeSet);
    if (merged.empty) {
      nextPending.pop();
    } else {
      nextPending[nextPending.length - 1] = { kind: "edit", changeSet: merged };
    }
  } else if (!changeSet.empty) {
    nextPending.push({ kind: "edit", changeSet });
  }

  return {
    changeSet,
    replica: {
      ...replica,
      displayText: nextDisplay,
      pending: nextPending,
      selection: nextSelection,
    },
  };
}

export function queueReplicaBarrier(
  replica: OptimisticReplica,
  barrierId: string,
): OptimisticReplica {
  const nextPending: PendingReplicaItem[] = [...replica.pending, { kind: "barrier", barrierId }];
  return {
    ...replica,
    pending: nextPending,
  };
}

export function takeOutboundReplicaEdit(
  replica: OptimisticReplica,
  clientEditId: string,
): {
  readonly replica: OptimisticReplica;
  readonly outbound: OutboundLocalEdit | undefined;
} {
  const first = replica.pending[0];
  if (replica.inFlight !== undefined || first?.kind !== "edit" || first.changeSet.empty) {
    return { replica, outbound: undefined };
  }
  const remaining = replica.pending.slice(1);
  const inFlight: InFlightLocalEdit = {
    clientEditId,
    baseRev: replica.baseRev,
    changeSet: first.changeSet,
  };
  return {
    replica: {
      ...replica,
      inFlight,
      pending: remaining,
    },
    outbound: {
      clientEditId,
      baseRev: replica.baseRev,
      changes: first.changeSet.toChanges(),
    },
  };
}

export function takeReplicaBarrier(replica: OptimisticReplica): {
  readonly replica: OptimisticReplica;
  readonly barrierId: string | undefined;
} {
  const first = replica.pending[0];
  if (replica.inFlight !== undefined || first?.kind !== "barrier") {
    return { replica, barrierId: undefined };
  }
  const remaining = replica.pending.slice(1);
  return {
    replica: {
      ...replica,
      pending: remaining,
    },
    barrierId: first.barrierId,
  };
}

export function hasPendingReplicaEdits(replica: OptimisticReplica): boolean {
  return replica.inFlight !== undefined || replica.pending.some((item) => item.kind === "edit");
}

export interface ReconciledCommit {
  readonly replica: OptimisticReplica;
  readonly displayChange: ChangeSet | undefined;
}

export function reconcileCommit(
  replica: OptimisticReplica,
  commit: Pick<RevisionCommit, "rev" | "clientEditId" | "changeSet">,
): ReconciledCommit {
  if (commit.rev <= replica.baseRev) {
    return { replica, displayChange: undefined };
  }
  if (commit.rev !== replica.baseRev + 1) {
    throw new RangeError(
      `Authority revision gap: expected ${replica.baseRev + 1}, received ${commit.rev}.`,
    );
  }

  if (
    replica.inFlight !== undefined &&
    commit.clientEditId !== undefined &&
    replica.inFlight.clientEditId === commit.clientEditId
  ) {
    const matchesInFlight = sameChangeSet(replica.inFlight.changeSet, commit.changeSet);
    const nextBaseText =
      matchesInFlight && !hasPendingEdit(replica.pending)
        ? replica.displayText
        : replica.baseText.apply(commit.changeSet);
    const nextDisplay = matchesInFlight
      ? replica.displayText
      : applyPendingEdits(nextBaseText, replica.pending);
    return {
      replica: {
        baseRev: commit.rev,
        baseText: nextBaseText,
        displayText: nextDisplay,
        inFlight: undefined,
        pending: replica.pending,
        selection: clampSelection(replica.selection, nextDisplay.length),
      },
      displayChange: undefined,
    };
  }

  const nextBaseText = replica.baseText.apply(commit.changeSet);

  let incoming = commit.changeSet;
  let nextInFlight = replica.inFlight;
  let nextDisplay = nextBaseText;

  if (nextInFlight !== undefined) {
    const mappedInFlight = nextInFlight.changeSet.map(incoming, 1);
    incoming = incoming.map(nextInFlight.changeSet, -1);
    nextInFlight = {
      ...nextInFlight,
      changeSet: mappedInFlight,
    };
    nextDisplay = nextDisplay.apply(mappedInFlight);
  }

  const nextPending: PendingReplicaItem[] = [];
  for (const item of replica.pending) {
    if (item.kind === "barrier") {
      nextPending.push(item);
      continue;
    }
    const mapped = item.changeSet.map(incoming, 1);
    incoming = incoming.map(item.changeSet, -1);
    if (!mapped.empty) {
      nextPending.push({ kind: "edit", changeSet: mapped });
      nextDisplay = nextDisplay.apply(mapped);
    }
  }

  return {
    replica: {
      baseRev: commit.rev,
      baseText: nextBaseText,
      displayText: nextDisplay,
      inFlight: nextInFlight,
      pending: nextPending,
      selection: mapSelection(replica.selection, incoming),
    },
    displayChange: incoming,
  };
}

export function setReplicaSelection(
  replica: OptimisticReplica,
  selection: SelectionRange,
): OptimisticReplica {
  return {
    ...replica,
    selection: clampSelection(selection, replica.displayText.length),
  };
}
