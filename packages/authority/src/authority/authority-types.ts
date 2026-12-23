import type { ActorId, DocumentUri, FileMove, SelectionRange, TextChange } from "@irudd-text/core";
import type { DiskFiles, WatchFile } from "../fs/file-io.ts";
import type { AgentPresence, Question, Scene } from "../desk/desk-schemas.ts";
import type { OpenBufferSummary, PersistedFolderRecord } from "../ipc/authority-api.ts";

export type {
  BufferEditOutcome,
  DirectoryEntry,
  EditorStateSnapshot,
  FolderFiles,
  OpenBufferSummary,
  OpenFileResult,
  ReadDirectoryResult,
  SaveBufferResult,
} from "../ipc/authority-api.ts";

export interface PlaceInFileList {
  readonly uri: DocumentUri;
  readonly isFolder: boolean;
}

export type AuthorityEvent =
  | {
      readonly kind: "buffer_opened";
      readonly buffer: OpenBufferSummary;
      readonly content: string;
      readonly selection: SelectionRange;
    }
  | {
      readonly kind: "buffer_closed";
      readonly uri: DocumentUri;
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
      readonly kind: "directory_changed";
      readonly path: string;
      readonly uri: DocumentUri;
    }
  | {
      readonly kind: "active_buffer_changed";
      readonly uri: DocumentUri;
      readonly line?: number | undefined;
      readonly column?: number | undefined;
    }
  | {
      readonly kind: "entry_moved";
      readonly move: FileMove;
      readonly folders: readonly PersistedFolderRecord[];
    }
  | { readonly kind: "entry_deleted"; readonly entryUri: DocumentUri }
  | { readonly kind: "show_in_file_list"; readonly place: PlaceInFileList }
  | { readonly kind: "agent_presence"; readonly presence: AgentPresence }
  | { readonly kind: "question_changed"; readonly question: Question }
  | { readonly kind: "question_removed"; readonly questionId: string }
  | { readonly kind: "scene_shown"; readonly scene: Scene }
  | { readonly kind: "scene_removed"; readonly sceneId: string };

export interface AuthorityOptions {
  readonly stateDir: string;
  readonly enableDiskWatcher?: boolean | undefined;
  readonly watcherDebounceMs?: number | undefined;
  readonly diskFiles?: DiskFiles | undefined;
  readonly watchFile?: WatchFile | undefined;
  readonly moveToTrash?: ((entryPath: string) => Promise<void>) | undefined;
}
