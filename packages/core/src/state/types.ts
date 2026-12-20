import type { ChangeSet, DocumentUri, LineEnding, Text, TextChange } from "../text/types.ts";

export type ActorId = string;

export const HUMAN_ACTOR_ID: ActorId = "human";
export const DISK_ACTOR_ID: ActorId = "disk";

export interface SelectionRange {
  readonly anchor: number;
  readonly head: number;
}

export interface NormalizedSelection {
  readonly from: number;
  readonly to: number;
  readonly anchor: number;
  readonly head: number;
}

export interface OwnUndoEntry {
  readonly kind: "own";
  readonly inverse: ChangeSet;
  readonly selectionBefore: SelectionRange;
  readonly selectionAfter: SelectionRange;
  readonly timestampMs: number;
  readonly groupable: boolean;
}

export interface RemoteUndoEntry {
  readonly kind: "remote";
  readonly changeSet: ChangeSet;
}

export type UndoStackEntry = OwnUndoEntry | RemoteUndoEntry;

export interface UndoHistory {
  readonly undo: readonly UndoStackEntry[];
  readonly redo: readonly UndoStackEntry[];
}

export interface ActorSession {
  readonly actorId: ActorId;
  readonly selection: SelectionRange;
  readonly history: UndoHistory;
}

export interface RevisionCommit {
  readonly rev: number;
  readonly actorId: ActorId;
  readonly clientEditId?: string | undefined;
  readonly changeSet: ChangeSet;
  readonly inverse: ChangeSet;
  readonly changes: readonly TextChange[];
  readonly baseLength: number;
  readonly newLength: number;
  readonly timestampMs: number;
}

export interface DiskConflict {
  readonly diskContent: string;
  readonly detectedAtMs: number;
}

export interface DocumentState {
  readonly uri: DocumentUri;
  readonly loadId: string;
  readonly readOnly: boolean;
  readonly text: Text;
  readonly rev: number;
  readonly lineEnding: LineEnding;
  readonly hasBom: boolean;
  readonly dirty: boolean;
  readonly lastSavedRev: number;
  readonly lastSavedContent: string;
  readonly diskConflict: DiskConflict | undefined;
  readonly commits: readonly RevisionCommit[];
  readonly sessions: Readonly<Record<ActorId, ActorSession>>;
}

export type EditConcurrencyMode = "rebase" | "reject-on-overlap";

export interface EditConflictRegion {
  readonly startLine: number;
  readonly endLine: number;
  readonly currentText: string;
  readonly truncated?: boolean | undefined;
}

export interface EditRequest {
  readonly actorId: ActorId;
  readonly baseRev: number;
  readonly changes: readonly TextChange[];
  readonly mode: EditConcurrencyMode;
  readonly clientEditId?: string | undefined;
  readonly selectionAfter?: SelectionRange | undefined;
  readonly recordUndo?: boolean | undefined;
  readonly groupable?: boolean | undefined;
  readonly timestampMs?: number | undefined;
}

export type EditRejectionReason = "read_only" | "invalid_base_rev" | "invalid_range" | "conflict";

export type EditResult =
  | {
      readonly ok: true;
      readonly state: DocumentState;
      readonly commit: RevisionCommit;
      readonly rebased: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: EditRejectionReason;
      readonly currentRev: number;
      readonly message: string;
      readonly conflictRegion?: EditConflictRegion | undefined;
    };

export type CommandSite = "model" | "view" | "app";

export interface ViewportLine {
  readonly number: number;
  readonly text: string;
}

export interface ViewportSnapshot {
  readonly uri: DocumentUri;
  readonly rev: number;
  readonly firstVisibleLine: number;
  readonly lastVisibleLine: number;
  readonly cursorLine: number;
  readonly cursorColumn: number;
  readonly selection: SelectionRange;
  readonly visibleLines: readonly ViewportLine[];
}
