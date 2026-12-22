import {
  applyEdit,
  isDirty,
  reconstructTextAtRev,
  redoActor,
  undoActor,
  type ActorId,
  type DocumentState,
  type RevisionCommit,
  type SelectionRange,
  type TextChange,
} from "@irudd-text/core";
import type { BufferEditOutcome } from "./authority-types.ts";
import type { StructuredBufferEdit } from "../ipc/authority-api.ts";
import { translateStructuredEdits } from "./edit-translation.ts";

export type StateMutationResult =
  | {
      readonly outcome: BufferEditOutcome;
      readonly nextState?: undefined;
      readonly commit?: undefined;
    }
  | {
      readonly outcome: BufferEditOutcome;
      readonly nextState: DocumentState;
      readonly commit: RevisionCommit;
    };

export function applyStructuredEditToState(
  state: DocumentState,
  options: {
    readonly actorId: ActorId;
    readonly loadId: string;
    readonly baseRev: number;
    readonly edits: readonly StructuredBufferEdit[];
  },
): StateMutationResult {
  if (options.loadId !== state.loadId) {
    return {
      outcome: {
        applied: false,
        saved: false,
        conflict: false,
        reloaded: true,
        rebased: false,
        loadId: state.loadId,
        rev: state.rev,
        dirty: isDirty(state),
        error: "Buffer was reloaded or reopened; read it again before editing.",
      },
    };
  }

  const baseText = reconstructTextAtRev(state, options.baseRev);
  if (!baseText) {
    return {
      outcome: {
        applied: false,
        saved: false,
        conflict: false,
        rebased: false,
        loadId: state.loadId,
        rev: state.rev,
        dirty: isDirty(state),
        error: `Revision ${options.baseRev} is not available (current rev ${state.rev}).`,
      },
    };
  }

  const translated = translateStructuredEdits(baseText, options.edits);
  if (!translated.ok) {
    return {
      outcome: {
        applied: false,
        saved: false,
        conflict: false,
        rebased: false,
        loadId: state.loadId,
        rev: state.rev,
        dirty: isDirty(state),
        error: translated.message,
      },
    };
  }

  let effectiveChanges = translated.changes;
  if (effectiveChanges.length === 0) {
    const isReplace = options.edits.some((edit) => edit.kind === "replace");
    if (!isReplace || state.text.toString() === baseText.toString()) {
      return {
        outcome: {
          applied: true,
          saved: false,
          conflict: false,
          rebased: false,
          loadId: state.loadId,
          rev: state.rev,
          dirty: isDirty(state),
        },
      };
    }
    effectiveChanges = [{ from: 0, to: baseText.length, insert: baseText.toString() }];
  }

  const result = applyEdit(state, {
    actorId: options.actorId,
    baseRev: options.baseRev,
    changes: effectiveChanges,
    mode: "reject-on-overlap",
    recordUndo: true,
    groupable: false,
  });

  if (!result.ok) {
    return {
      outcome: {
        applied: false,
        saved: false,
        conflict: result.reason === "conflict",
        rebased: false,
        loadId: state.loadId,
        rev: result.currentRev,
        dirty: isDirty(state),
        error: result.message,
        conflictRegion: result.conflictRegion,
      },
    };
  }

  return {
    nextState: result.state,
    commit: result.commit,
    outcome: {
      applied: true,
      saved: false,
      conflict: false,
      rebased: result.rebased,
      loadId: result.state.loadId,
      rev: result.state.rev,
      dirty: isDirty(result.state),
    },
  };
}

export function applyRawChangesToState(
  state: DocumentState,
  options: {
    readonly actorId: ActorId;
    readonly baseRev: number;
    readonly changes: readonly TextChange[];
    readonly clientEditId?: string | undefined;
    readonly selectionAfter?: SelectionRange | undefined;
    readonly groupable?: boolean | undefined;
  },
): StateMutationResult {
  const result = applyEdit(state, {
    actorId: options.actorId,
    baseRev: options.baseRev,
    changes: options.changes,
    clientEditId: options.clientEditId,
    selectionAfter: options.selectionAfter,
    mode: "rebase",
    recordUndo: true,
    groupable: options.groupable ?? true,
  });
  if (!result.ok) {
    return {
      outcome: {
        applied: false,
        saved: false,
        conflict: result.reason === "conflict",
        rebased: false,
        rev: result.currentRev,
        dirty: isDirty(state),
        error: result.message,
      },
    };
  }
  return {
    nextState: result.state,
    commit: result.commit,
    outcome: {
      applied: true,
      saved: false,
      conflict: false,
      rebased: result.rebased,
      rev: result.state.rev,
      dirty: isDirty(result.state),
    },
  };
}

export function applyUndoRedoToState(
  state: DocumentState,
  actorId: ActorId,
  direction: "undo" | "redo",
): StateMutationResult {
  const result = direction === "undo" ? undoActor(state, actorId) : redoActor(state, actorId);
  if (!result.ok) {
    return {
      outcome: {
        applied: false,
        saved: false,
        conflict: false,
        rebased: false,
        rev: state.rev,
        dirty: isDirty(state),
        error: direction === "undo" ? "Nothing to undo." : "Nothing to redo.",
      },
    };
  }
  return {
    nextState: result.state,
    commit: result.commit,
    outcome: {
      applied: true,
      saved: false,
      conflict: false,
      rebased: false,
      rev: result.state.rev,
      dirty: isDirty(result.state),
    },
  };
}
