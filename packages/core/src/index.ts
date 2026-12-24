export type {
  ChangeSet,
  CodeUnits,
  DocumentScheme,
  DocumentUri,
  LineEnding,
  LineInfo,
  MapBias,
  PositionAssociation,
  SaveLineEnding,
  Text,
  TextChange,
} from "./text/types.ts";
export { isInFolder, uriAfterMove, type FileMove } from "./text/file-move.ts";
export {
  anchorForLines,
  followFile,
  followText,
  linesOfAnchor,
  moveMark,
  moveQuestion,
  moveScene,
  sceneTouches,
  arrangementAfterMove,
  type Anchor,
  type MovePlace,
  type Place,
} from "./text/places.ts";
export { createChangeSet } from "./text/change-set.ts";
export { RopeText } from "./text/rope-text.ts";
export {
  detectLineEnding,
  detectSaveLineEnding,
  normalizeLineEndings,
} from "./text/line-endings.ts";
export { computeMinimalChangeSet } from "./diff/minimal-diff.ts";
export {
  DISK_ACTOR_ID,
  HUMAN_ACTOR_ID,
  type ActorId,
  type ActorSession,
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
  markDocumentSavedAt,
  reconstructTextAtRev,
  redoActor,
  resolveDiskConflictKeepBuffer,
  replaceTextWithDiskContent,
  resolveDiskConflictReload,
  undoActor,
  updateActorSelection,
  type CreateDocumentOptions,
  type DiskUpdateOptions,
  type DiskUpdateOutcome,
  type UndoRedoOutcome,
} from "./state/document-state.ts";
export {
  applyLocalReplicaEdit,
  createOptimisticReplica,
  hasPendingReplicaEdits,
  queueReplicaBarrier,
  reconcileCommit,
  setReplicaSelection,
  takeOutboundReplicaEdit,
  takeReplicaBarrier,
  type InFlightLocalEdit,
  type OptimisticReplica,
  type OutboundLocalEdit,
  type PendingReplicaItem,
  type ReconciledCommit,
} from "./sync/optimistic-replica.ts";
