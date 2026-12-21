import type { ActorId, DocumentUri, SelectionRange, TextChange } from "@irudd-text/core";
import type { DiskFiles, WatchFile } from "../fs/file-io.ts";
import type { OpenBufferSummary, PersistedFolderRecord } from "../ipc/authority-api.ts";

export type {
  BufferEditOutcome,
  EditorStateSnapshot,
  OpenBufferSummary,
  OpenFileResult,
  SaveBufferResult,
} from "../ipc/authority-api.ts";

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
