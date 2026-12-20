import type {
  ActorId,
  DocumentUri,
  EditConflictRegion,
  SelectionRange,
  TextChange,
  ViewportSnapshot,
} from "@irudd-text/core";
import type { DiskFiles, WatchFile } from "../fs/file-io.ts";
import type { PersistedFolderRecord } from "../persistence/recovery-store.ts";

export interface OpenBufferSummary {
  readonly uri: DocumentUri;
  readonly loadId: string;
  readonly rev: number;
  readonly lineCount: number;
  readonly dirty: boolean;
  readonly readOnly: boolean;
  readonly hasDiskConflict: boolean;
}

export interface OpenFileResult {
  readonly uri: DocumentUri;
  readonly loadId: string;
  readonly rev: number;
  readonly lineCount: number;
  readonly dirty: boolean;
  readonly readOnly: boolean;
  readonly recoveredFromStore: boolean;
  readonly selection: SelectionRange;
}

export interface BufferEditOutcome {
  readonly applied: boolean;
  readonly saved: boolean;
  readonly conflict: boolean;
  readonly reloaded?: boolean | undefined;
  readonly rebased: boolean;
  readonly loadId?: string | undefined;
  readonly rev: number;
  readonly dirty: boolean;
  readonly error?: string | undefined;
  readonly conflictRegion?: EditConflictRegion | undefined;
}

export interface SaveBufferResult {
  readonly uri: DocumentUri;
  readonly loadId: string;
  readonly rev: number;
  readonly saved: boolean;
  readonly conflict: boolean;
  readonly error?: string | undefined;
}

export interface EditorStateSnapshot {
  readonly folders: readonly PersistedFolderRecord[];
  readonly buffers: readonly OpenBufferSummary[];
  readonly activeUri: DocumentUri | undefined;
  readonly windowAttached: boolean;
  readonly viewport: ViewportSnapshot | undefined;
}

export type AuthorityEvent =
  | {
      readonly kind: "buffer_opened";
      readonly buffer: OpenBufferSummary;
      readonly content: string;
      readonly selection: SelectionRange;
    }
  | {
      readonly kind: "buffer_committed";
      readonly uri: DocumentUri;
      readonly rev: number;
      readonly actorId: ActorId;
      readonly clientEditId?: string | undefined;
      readonly changes: readonly TextChange[];
      readonly dirty: boolean;
      readonly readOnly: boolean;
      readonly hasDiskConflict: boolean;
      readonly humanSelection: SelectionRange;
    }
  | {
      readonly kind: "buffer_status_changed";
      readonly uri: DocumentUri;
      readonly dirty: boolean;
      readonly readOnly: boolean;
      readonly hasDiskConflict: boolean;
    }
  | {
      readonly kind: "disk_conflict";
      readonly uri: DocumentUri;
      readonly detectedAtMs: number;
    }
  | {
      readonly kind: "buffer_saved";
      readonly uri: DocumentUri;
      readonly rev: number;
      readonly dirty: boolean;
    }
  | {
      readonly kind: "folder_opened";
      readonly folder: PersistedFolderRecord;
    }
  | {
      readonly kind: "active_buffer_changed";
      readonly uri: DocumentUri;
      readonly line?: number | undefined;
      readonly column?: number | undefined;
    };

export interface AuthorityOptions {
  readonly stateDir: string;
  readonly enableDiskWatcher?: boolean | undefined;
  readonly watcherDebounceMs?: number | undefined;
  readonly diskFiles?: DiskFiles | undefined;
  readonly watchFile?: WatchFile | undefined;
}
