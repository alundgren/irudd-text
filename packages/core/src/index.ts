export type {
  ChangeSet,
  DocumentScheme,
  DocumentUri,
  LineEnding,
  LineInfo,
  MapBias,
  PositionAssociation,
  Text,
  TextChange,
} from "./text/types.ts";
export { createChangeSet } from "./text/change-set.ts";
export { StringText, detectLineEnding, normalizeLineEndings } from "./text/string-text.ts";
export { computeMinimalChangeSet } from "./diff/minimal-diff.ts";
export {
  DISK_ACTOR_ID,
  HUMAN_ACTOR_ID,
  type ActorId,
  type ActorSession,
  type CommandSite,
  type DiskConflict,
  type DocumentState,
  type EditConcurrencyMode,
  type EditConflictRegion,
  type EditRejectionReason,
  type EditRequest,
  type EditResult,
  type NormalizedSelection,
  type OwnUndoEntry,
  type RemoteUndoEntry,
  type RevisionCommit,
  type SelectionRange,
  type UndoHistory,
  type UndoStackEntry,
  type ViewportLine,
  type ViewportSnapshot,
} from "./state/types.ts";
export {
  clampSelection,
  createSelection,
  mapSelection,
  normalizeSelection,
} from "./state/selection.ts";
export {
  EMPTY_UNDO_HISTORY,
  popHistoryStep,
  recordOwnUndoEdit,
  recordRemoteUndoEdit,
  type PoppedUndoStep,
} from "./state/undo.ts";
export {
  applyDiskUpdate,
  applyEdit,
  createDocumentState,
  isDirty,
  markDocumentSaved,
  markDocumentSavedAt,
  reconstructTextAtRev,
  redoActor,
  resolveDiskConflictKeepBuffer,
  replaceTextWithDiskContent,
  resolveDiskConflictReload,
  undoActor,
  updateActorSelection,
  type CreateDocumentOptions,
  type DiskUpdateOutcome,
  type UndoRedoOutcome,
} from "./state/document-state.ts";
export {
  applyLocalReplicaEdit,
  createOptimisticReplica,
  reconcileAuthorityCommit,
  resyncReplica,
  setReplicaSelection,
  takeOutboundReplicaEdit,
  type InFlightLocalEdit,
  type OptimisticReplica,
  type OutboundLocalEdit,
} from "./sync/optimistic-replica.ts";
