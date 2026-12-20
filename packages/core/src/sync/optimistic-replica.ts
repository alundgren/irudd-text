import { createChangeSet } from "../text/change-set.ts";
import { StringText } from "../text/string-text.ts";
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

export interface OptimisticReplica {
  readonly baseRev: number;
  readonly baseText: Text;
  readonly displayText: Text;
  readonly inFlight: InFlightLocalEdit | undefined;
  readonly buffered: ChangeSet | undefined;
  readonly selection: SelectionRange;
}

function normalizeLineEndings(value: string): string {
  return value.includes("\r") ? value.replace(/\r\n?/g, "\n") : value;
}

export function createOptimisticReplica(
  content: string,
  rev: number,
  selection: SelectionRange = createSelection(0, 0),
): OptimisticReplica {
  const text = StringText.of(normalizeLineEndings(content));
  return {
    baseRev: rev,
    baseText: text,
    displayText: text,
    inFlight: undefined,
    buffered: undefined,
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
  const nextBuffered = replica.buffered ? replica.buffered.compose(changeSet) : changeSet;

  return {
    changeSet,
    replica: {
      ...replica,
      displayText: nextDisplay,
      buffered: nextBuffered.empty ? undefined : nextBuffered,
      selection: nextSelection,
    },
  };
}

export function takeOutboundReplicaEdit(
  replica: OptimisticReplica,
  clientEditId: string,
): {
  readonly replica: OptimisticReplica;
  readonly outbound: OutboundLocalEdit | undefined;
} {
  if (replica.inFlight !== undefined || replica.buffered === undefined || replica.buffered.empty) {
    return { replica, outbound: undefined };
  }
  const inFlight: InFlightLocalEdit = {
    clientEditId,
    baseRev: replica.baseRev,
    changeSet: replica.buffered,
  };
  return {
    replica: {
      ...replica,
      inFlight,
      buffered: undefined,
    },
    outbound: {
      clientEditId,
      baseRev: replica.baseRev,
      changes: replica.buffered.toChanges(),
    },
  };
}

export function reconcileAuthorityCommit(
  replica: OptimisticReplica,
  commit: Pick<RevisionCommit, "rev" | "clientEditId" | "changeSet">,
): OptimisticReplica {
  if (commit.rev <= replica.baseRev) {
    return replica;
  }
  if (commit.rev !== replica.baseRev + 1) {
    throw new RangeError(
      `Authority revision gap: expected ${replica.baseRev + 1}, received ${commit.rev}.`,
    );
  }

  const nextBaseText = replica.baseText.apply(commit.changeSet);
  if (
    replica.inFlight !== undefined &&
    commit.clientEditId !== undefined &&
    replica.inFlight.clientEditId === commit.clientEditId
  ) {
    const nextDisplay = replica.buffered ? nextBaseText.apply(replica.buffered) : nextBaseText;
    return {
      baseRev: commit.rev,
      baseText: nextBaseText,
      displayText: nextDisplay,
      inFlight: undefined,
      buffered: replica.buffered,
      selection: clampSelection(replica.selection, nextDisplay.length),
    };
  }

  let incoming = commit.changeSet;
  let nextInFlight = replica.inFlight;
  let nextBuffered = replica.buffered;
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

  if (nextBuffered !== undefined) {
    const mappedBuffered = nextBuffered.map(incoming, 1);
    incoming = incoming.map(nextBuffered, -1);
    nextBuffered = mappedBuffered.empty ? undefined : mappedBuffered;
    if (nextBuffered !== undefined) {
      nextDisplay = nextDisplay.apply(nextBuffered);
    }
  }

  return {
    baseRev: commit.rev,
    baseText: nextBaseText,
    displayText: nextDisplay,
    inFlight: nextInFlight,
    buffered: nextBuffered,
    selection: mapSelection(replica.selection, incoming),
  };
}

export function resyncReplica(
  content: string,
  rev: number,
  selection: SelectionRange = createSelection(0, 0),
): OptimisticReplica {
  return createOptimisticReplica(content, rev, selection);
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
