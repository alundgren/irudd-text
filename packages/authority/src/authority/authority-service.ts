import crypto from "node:crypto";
import path from "node:path";
import {
  HUMAN_ACTOR_ID,
  applyDiskUpdate,
  applyEdit,
  createDocumentState,
  createSelection,
  markDocumentSaved,
  reconstructTextAtRev,
  redoActor,
  resolveDiskConflictKeepBuffer,
  resolveDiskConflictReload,
  undoActor,
  updateActorSelection,
  type ActorId,
  type DocumentState,
  type DocumentUri,
  type RevisionCommit,
  type SelectionRange,
  type TextChange,
  type ViewportSnapshot,
} from "@irudd-text/core";
import { DiskWatcher } from "../fs/disk-watcher.ts";
import { readDiskFile, writeDiskFileAtomic } from "../fs/file-io.ts";
import { inspectFolder, listFolderFiles } from "../fs/folder-discovery.ts";
import {
  documentUriToFilePath,
  filePathToDocumentUri,
  normalizeTargetToFilePath,
} from "../fs/uri.ts";
import { RecoveryStore, type PersistedFolderRecord } from "../persistence/recovery-store.ts";
import type {
  AuthorityEvent,
  AuthorityOptions,
  BufferEditOutcome,
  EditorStateSnapshot,
  OpenBufferSummary,
  OpenFileResult,
  SaveBufferResult,
} from "./authority-types.ts";
import {
  formatBufferRead,
  translateStructuredEdits,
  type BufferReadResult,
  type StructuredBufferEdit,
} from "./edit-translation.ts";

export type {
  AuthorityEvent,
  AuthorityOptions,
  BufferEditOutcome,
  EditorStateSnapshot,
  OpenBufferSummary,
  OpenFileResult,
  SaveBufferResult,
} from "./authority-types.ts";

function summarizeBuffer(state: DocumentState): OpenBufferSummary {
  return {
    uri: state.uri,
    rev: state.rev,
    lineCount: state.text.lines,
    dirty: state.dirty,
    readOnly: state.readOnly,
    hasDiskConflict: state.diskConflict !== undefined,
  };
}

function computePositionOffset(
  state: DocumentState,
  line?: number,
  column?: number,
): SelectionRange {
  if (line === undefined) {
    return state.sessions[HUMAN_ACTOR_ID]?.selection ?? createSelection(0, 0);
  }
  const clampedLine = Math.max(1, Math.min(state.text.lines, Math.trunc(line)));
  const info = state.text.line(clampedLine);
  const clampedColumn = Math.max(0, Math.min(info.text.length, Math.trunc((column ?? 1) - 1)));
  const offset = info.from + clampedColumn;
  return createSelection(offset, offset);
}

export class AuthorityService {
  private readonly store: RecoveryStore;
  private readonly watcher: DiskWatcher | undefined;
  private readonly watchCleanups = new Map<DocumentUri, () => void>();
  private readonly buffers = new Map<DocumentUri, DocumentState>();
  private readonly folders = new Map<string, PersistedFolderRecord>();
  private readonly subscribers = new Set<(event: AuthorityEvent) => void>();
  private activeUri: DocumentUri | undefined;
  private windowAttached = false;
  private viewport: ViewportSnapshot | undefined;
  private untitledCounter = 0;

  constructor(options: AuthorityOptions) {
    const dbPath = path.join(options.stateDir, "authority.sqlite");
    this.store = new RecoveryStore(dbPath);
    this.watcher =
      options.enableDiskWatcher === false
        ? undefined
        : new DiskWatcher({ debounceMs: options.watcherDebounceMs });
    for (const folder of this.store.listFolders()) {
      this.folders.set(folder.folderId, folder);
    }
  }

  subscribe(listener: (event: AuthorityEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  async openFolder(folderPath: string): Promise<PersistedFolderRecord> {
    const inspected = await inspectFolder(folderPath);
    const existing = this.store.getFolderByRootUri(inspected.rootUri);
    const record: PersistedFolderRecord = {
      folderId: existing?.folderId ?? crypto.randomUUID(),
      rootUri: inspected.rootUri,
      rootPath: inspected.rootPath,
      isGitRepo: inspected.isGitRepo,
      isWorktree: inspected.isWorktree,
      openedAtMs: existing?.openedAtMs ?? Date.now(),
    };
    this.store.upsertFolder(record);
    this.folders.set(record.folderId, record);
    this.emit({ kind: "folder_opened", folder: record });
    return record;
  }

  async listFolderFiles(folderPath: string, limit?: number): Promise<readonly string[]> {
    return listFolderFiles(folderPath, { limit });
  }

  async openFile(
    pathOrUri: string,
    options?: {
      readonly line?: number | undefined;
      readonly column?: number | undefined;
      readonly activate?: boolean | undefined;
    },
  ): Promise<OpenFileResult> {
    const filePath = normalizeTargetToFilePath(pathOrUri);
    if (!filePath) {
      throw new Error(`Unsupported file target: ${pathOrUri}`);
    }
    const uri = filePathToDocumentUri(filePath);
    const loaded = await this.loadOrGetFileBuffer(uri, filePath);
    let state = loaded.state;

    const selection = computePositionOffset(state, options?.line, options?.column);
    if (options?.line !== undefined) {
      state = updateActorSelection(state, HUMAN_ACTOR_ID, selection);
      this.buffers.set(uri, state);
    }

    const shouldActivate = options?.activate !== false;
    if (shouldActivate) {
      this.activeUri = uri;
    }

    this.emit({
      kind: "buffer_opened",
      buffer: summarizeBuffer(state),
      content: state.text.toString(),
      selection,
    });
    if (shouldActivate) {
      this.emit({
        kind: "active_buffer_changed",
        uri,
        line: options?.line,
        column: options?.column,
      });
    }

    return {
      uri,
      rev: state.rev,
      lineCount: state.text.lines,
      dirty: state.dirty,
      recoveredFromStore: loaded.recoveredFromStore,
      selection,
    };
  }

  private async loadOrGetFileBuffer(
    uri: DocumentUri,
    filePath: string,
  ): Promise<{ readonly state: DocumentState; readonly recoveredFromStore: boolean }> {
    const existing = this.buffers.get(uri);
    if (existing) {
      return { state: existing, recoveredFromStore: false };
    }
    const diskFile = await readDiskFile(filePath);
    const recovered = this.store.getRecoveryBuffer(uri);
    let state: DocumentState;
    let recoveredFromStore = false;

    if (recovered && recovered.dirty) {
      recoveredFromStore = true;
      state = createDocumentState({
        uri,
        content: recovered.content,
        lineEnding: recovered.lineEnding,
        hasBom: recovered.hasBom,
        dirty: true,
        lastSavedContent: diskFile.content,
        initialRev: recovered.rev,
      });
      if (recovered.lastSavedContent !== diskFile.content) {
        state = applyDiskUpdate(state, diskFile.rawContent).state;
      }
    } else {
      state = createDocumentState({
        uri,
        content: diskFile.rawContent,
        lineEnding: diskFile.lineEnding,
        hasBom: diskFile.hasBom,
        dirty: false,
      });
    }
    this.buffers.set(uri, state);
    this.startWatchingFile(uri, filePath);
    this.persistBuffer(state);
    return { state, recoveredFromStore };
  }

  createUntitled(initialContent = ""): OpenFileResult {
    this.untitledCounter++;
    const uri = `untitled:buffer-${this.untitledCounter}` as DocumentUri;
    const state = createDocumentState({
      uri,
      content: initialContent,
      dirty: initialContent.length > 0,
      lastSavedContent: "",
    });
    this.buffers.set(uri, state);
    this.activeUri = uri;
    this.persistBuffer(state);
    const selection = createSelection(0, 0);
    this.emit({
      kind: "buffer_opened",
      buffer: summarizeBuffer(state),
      content: state.text.toString(),
      selection,
    });
    return {
      uri,
      rev: state.rev,
      lineCount: state.text.lines,
      dirty: state.dirty,
      recoveredFromStore: false,
      selection,
    };
  }

  getBufferSnapshot(uri: DocumentUri):
    | {
        readonly summary: OpenBufferSummary;
        readonly content: string;
        readonly selection: SelectionRange;
        readonly diskConflictContent?: string | undefined;
      }
    | undefined {
    const state = this.buffers.get(uri);
    if (!state) {
      return undefined;
    }
    return {
      summary: summarizeBuffer(state),
      content: state.text.toString(),
      selection: state.sessions[HUMAN_ACTOR_ID]?.selection ?? createSelection(0, 0),
      diskConflictContent: state.diskConflict?.diskContent,
    };
  }

  readBuffer(options: {
    readonly uri: DocumentUri;
    readonly startLine?: number | undefined;
    readonly endLine?: number | undefined;
    readonly maxBytes?: number | undefined;
  }): BufferReadResult {
    const state = this.requireBuffer(options.uri);
    return formatBufferRead(state, options);
  }

  editBuffer(options: {
    readonly uri: DocumentUri;
    readonly actorId: ActorId;
    readonly baseRev: number;
    readonly edits: readonly StructuredBufferEdit[];
  }): BufferEditOutcome {
    const state = this.requireBuffer(options.uri);
    const baseText = reconstructTextAtRev(state, options.baseRev);
    if (!baseText) {
      return {
        applied: false,
        saved: false,
        conflict: false,
        rebased: false,
        rev: state.rev,
        dirty: state.dirty,
        error: `Revision ${options.baseRev} is not available (current rev ${state.rev}).`,
      };
    }

    const translated = translateStructuredEdits(baseText, options.edits);
    if (!translated.ok) {
      return {
        applied: false,
        saved: false,
        conflict: false,
        rebased: false,
        rev: state.rev,
        dirty: state.dirty,
        error: translated.message,
      };
    }

    const result = applyEdit(state, {
      actorId: options.actorId,
      baseRev: options.baseRev,
      changes: translated.changes,
      mode: "reject-on-overlap",
      recordUndo: true,
      groupable: false,
    });

    if (!result.ok) {
      return {
        applied: false,
        saved: false,
        conflict: result.reason === "conflict",
        rebased: false,
        rev: result.currentRev,
        dirty: state.dirty,
        error: result.message,
        conflictRegion: result.conflictRegion,
      };
    }

    this.commitState(result.state, result.commit);
    return {
      applied: true,
      saved: false,
      conflict: false,
      rebased: result.rebased,
      rev: result.state.rev,
      dirty: result.state.dirty,
    };
  }

  applyRawChanges(options: {
    readonly uri: DocumentUri;
    readonly actorId: ActorId;
    readonly baseRev: number;
    readonly changes: readonly TextChange[];
    readonly clientEditId?: string | undefined;
    readonly selectionAfter?: SelectionRange | undefined;
    readonly groupable?: boolean | undefined;
  }): BufferEditOutcome {
    const state = this.requireBuffer(options.uri);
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
        applied: false,
        saved: false,
        conflict: result.reason === "conflict",
        rebased: false,
        rev: result.currentRev,
        dirty: state.dirty,
        error: result.message,
      };
    }
    this.commitState(result.state, result.commit);
    return {
      applied: true,
      saved: false,
      conflict: false,
      rebased: result.rebased,
      rev: result.state.rev,
      dirty: result.state.dirty,
    };
  }

  async saveBuffer(uri: DocumentUri): Promise<SaveBufferResult> {
    const state = this.requireBuffer(uri);
    const filePath = documentUriToFilePath(uri);
    if (!filePath) {
      throw new Error(`Cannot save non-file buffer ${uri} without a path.`);
    }
    await writeDiskFileAtomic(filePath, state.text.toString(), {
      lineEnding: state.lineEnding,
      hasBom: state.hasBom,
    });
    const savedState = markDocumentSaved(state);
    this.buffers.set(uri, savedState);
    this.persistBuffer(savedState);
    this.emit({ kind: "buffer_saved", uri, rev: savedState.rev });
    return { uri, rev: savedState.rev, saved: true };
  }

  undo(uri: DocumentUri, actorId: ActorId = HUMAN_ACTOR_ID): BufferEditOutcome {
    const state = this.requireBuffer(uri);
    const outcome = undoActor(state, actorId);
    if (!outcome.ok) {
      return {
        applied: false,
        saved: false,
        conflict: false,
        rebased: false,
        rev: state.rev,
        dirty: state.dirty,
        error: "Nothing to undo.",
      };
    }
    this.commitState(outcome.state, outcome.commit);
    return {
      applied: true,
      saved: false,
      conflict: false,
      rebased: false,
      rev: outcome.state.rev,
      dirty: outcome.state.dirty,
    };
  }

  redo(uri: DocumentUri, actorId: ActorId = HUMAN_ACTOR_ID): BufferEditOutcome {
    const state = this.requireBuffer(uri);
    const outcome = redoActor(state, actorId);
    if (!outcome.ok) {
      return {
        applied: false,
        saved: false,
        conflict: false,
        rebased: false,
        rev: state.rev,
        dirty: state.dirty,
        error: "Nothing to redo.",
      };
    }
    this.commitState(outcome.state, outcome.commit);
    return {
      applied: true,
      saved: false,
      conflict: false,
      rebased: false,
      rev: outcome.state.rev,
      dirty: outcome.state.dirty,
    };
  }

  resolveDiskConflict(
    uri: DocumentUri,
    resolution: "keep_buffer" | "reload_disk",
  ): OpenBufferSummary {
    const state = this.requireBuffer(uri);
    if (resolution === "keep_buffer") {
      const nextState = resolveDiskConflictKeepBuffer(state);
      this.buffers.set(uri, nextState);
      this.persistBuffer(nextState);
      return summarizeBuffer(nextState);
    }
    const outcome = resolveDiskConflictReload(state);
    if (outcome.kind === "applied") {
      this.commitState(outcome.state, outcome.commit);
    } else {
      this.buffers.set(uri, outcome.state);
      this.persistBuffer(outcome.state);
    }
    return summarizeBuffer(outcome.state);
  }

  updateSelection(uri: DocumentUri, actorId: ActorId, selection: SelectionRange): void {
    const state = this.requireBuffer(uri);
    const nextState = updateActorSelection(state, actorId, selection);
    this.buffers.set(uri, nextState);
  }

  updateViewport(snapshot: ViewportSnapshot): void {
    this.windowAttached = true;
    this.viewport = snapshot;
    this.activeUri = snapshot.uri;
  }

  detachWindow(): void {
    this.windowAttached = false;
    this.viewport = undefined;
  }

  getEditorState(): EditorStateSnapshot {
    return {
      folders: [...this.folders.values()],
      buffers: [...this.buffers.values()].map(summarizeBuffer),
      activeUri: this.activeUri,
      windowAttached: this.windowAttached,
      viewport: this.viewport,
    };
  }

  async syncFileFromDisk(uri: DocumentUri): Promise<void> {
    const state = this.buffers.get(uri);
    if (!state) {
      return;
    }
    const filePath = documentUriToFilePath(uri);
    if (!filePath) {
      return;
    }
    let diskFile;
    try {
      diskFile = await readDiskFile(filePath);
    } catch {
      return;
    }
    const latestState = this.buffers.get(uri);
    if (!latestState) {
      return;
    }
    const outcome = applyDiskUpdate(latestState, diskFile.rawContent);
    if (outcome.kind === "applied") {
      this.commitState(outcome.state, outcome.commit);
    } else if (outcome.kind === "conflict") {
      this.buffers.set(uri, outcome.state);
      this.persistBuffer(outcome.state);
      this.emit({
        kind: "disk_conflict",
        uri,
        detectedAtMs: outcome.state.diskConflict?.detectedAtMs ?? Date.now(),
      });
    } else if (outcome.state !== latestState) {
      this.buffers.set(uri, outcome.state);
      this.persistBuffer(outcome.state);
    }
  }

  close(): void {
    for (const stopWatch of this.watchCleanups.values()) {
      stopWatch();
    }
    this.watchCleanups.clear();
    this.watcher?.close();
    this.store.close();
  }

  private requireBuffer(uri: DocumentUri): DocumentState {
    const state = this.buffers.get(uri);
    if (!state) {
      throw new Error(`Buffer is not open: ${uri}`);
    }
    return state;
  }

  private commitState(state: DocumentState, commit: RevisionCommit): void {
    this.buffers.set(state.uri, state);
    this.persistBuffer(state);
    this.emit({
      kind: "buffer_committed",
      uri: state.uri,
      rev: commit.rev,
      actorId: commit.actorId,
      clientEditId: commit.clientEditId,
      changes: commit.changes,
      dirty: state.dirty,
      humanSelection: state.sessions[HUMAN_ACTOR_ID]?.selection ?? createSelection(0, 0),
    });
  }

  private persistBuffer(state: DocumentState): void {
    if (state.dirty) {
      this.store.saveRecoveryBuffer({
        uri: state.uri,
        content: state.text.toString(),
        lastSavedContent: state.lastSavedContent,
        lineEnding: state.lineEnding,
        hasBom: state.hasBom,
        dirty: true,
        rev: state.rev,
        updatedAtMs: Date.now(),
      });
    } else {
      this.store.deleteRecoveryBuffer(state.uri);
    }
  }

  private startWatchingFile(uri: DocumentUri, filePath: string): void {
    if (!this.watcher || this.watchCleanups.has(uri)) {
      return;
    }
    const stop = this.watcher.watchFile(filePath, () => {
      void this.syncFileFromDisk(uri);
    });
    this.watchCleanups.set(uri, stop);
  }

  private emit(event: AuthorityEvent): void {
    for (const listener of this.subscribers) {
      listener(event);
    }
  }
}
