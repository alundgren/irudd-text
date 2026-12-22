import crypto from "node:crypto";
import path from "node:path";
import {
  HUMAN_ACTOR_ID,
  applyDiskUpdate,
  createDocumentState,
  createSelection,
  isDirty,
  replaceTextWithDiskContent,
  resolveDiskConflictKeepBuffer,
  resolveDiskConflictReload,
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
import {
  isMissingFileError,
  nodeDiskFiles,
  type DiskFiles,
  type WatchFile,
} from "../fs/file-io.ts";
import { inspectFolder, listFolderFiles } from "../fs/folder-discovery.ts";
import {
  documentUriToFilePath,
  filePathToDocumentUri,
  normalizeTargetToFilePath,
} from "../fs/uri.ts";
import type {
  BufferReadResult,
  BufferSnapshot,
  PersistedFolderRecord,
  StructuredBufferEdit,
  UnsavedWork,
} from "../ipc/authority-api.ts";
import { FolderStore } from "../persistence/folder-store.ts";
import { RecoveryStore } from "../persistence/recovery-store.ts";
import { StateDatabase } from "../persistence/state-database.ts";
import {
  applyRawChangesToState,
  applyStructuredEditToState,
  applyUndoRedoToState,
} from "./buffer-edit-ops.ts";
import {
  executeSafeBufferSave,
  loadInitialFileState,
  persistCommitForRecovery,
  persistDocumentRecovery,
  tryReadDiskFile,
} from "./buffer-file-ops.ts";
import type {
  AuthorityEvent,
  AuthorityOptions,
  BufferEditOutcome,
  EditorStateSnapshot,
  OpenBufferSummary,
  OpenFileResult,
  SaveBufferResult,
} from "./authority-types.ts";
import { formatBufferRead } from "./buffer-read.ts";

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
    loadId: state.loadId,
    rev: state.rev,
    lineCount: state.text.lines,
    dirty: isDirty(state),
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
  private readonly database: StateDatabase;
  private readonly store: RecoveryStore;
  private readonly folderStore: FolderStore;
  private readonly diskFiles: DiskFiles;
  private readonly watcher: DiskWatcher | undefined;
  private readonly watchFile: WatchFile | undefined;
  private readonly watchCleanups = new Map<DocumentUri, () => void>();
  private readonly buffers = new Map<DocumentUri, DocumentState>();
  private readonly folders = new Map<string, PersistedFolderRecord>();
  private readonly subscribers = new Set<(event: AuthorityEvent) => void>();
  private readonly inFlightOpens = new Map<
    DocumentUri,
    Promise<{ readonly state: DocumentState; readonly recoveredFromStore: boolean }>
  >();
  private readonly fileOperationQueues = new Map<DocumentUri, Promise<unknown>>();
  private activeUri: DocumentUri | undefined;
  private windowAttached = false;
  private viewport: ViewportSnapshot | undefined;

  constructor(options: AuthorityOptions) {
    this.database = new StateDatabase(path.join(options.stateDir, "authority.sqlite"));
    this.store = new RecoveryStore(this.database);
    this.folderStore = new FolderStore(this.database);
    this.diskFiles = options.diskFiles ?? nodeDiskFiles;
    const watcher =
      options.enableDiskWatcher === false || options.watchFile
        ? undefined
        : new DiskWatcher({ debounceMs: options.watcherDebounceMs });
    this.watcher = watcher;
    this.watchFile =
      options.watchFile ??
      (watcher ? (filePath, onChange) => watcher.watchFile(filePath, onChange) : undefined);
    for (const folder of this.folderStore.listFolders()) {
      this.folders.set(folder.folderId, folder);
    }
    this.restoreDirtyUntitledBuffers();
  }

  subscribe(listener: (event: AuthorityEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  async openFolder(folderPath: string): Promise<PersistedFolderRecord> {
    const inspected = await inspectFolder(folderPath);
    const existing = this.folderStore.getFolderByRootUri(inspected.rootUri);
    const record: PersistedFolderRecord = {
      folderId: existing?.folderId ?? crypto.randomUUID(),
      rootUri: inspected.rootUri,
      rootPath: inspected.rootPath,
      isGitRepo: inspected.isGitRepo,
      isWorktree: inspected.isWorktree,
      openedAtMs: existing?.openedAtMs ?? Date.now(),
    };
    this.folderStore.upsertFolder(record);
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
    let state = this.buffers.get(uri) ?? loaded.state;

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
      loadId: state.loadId,
      rev: state.rev,
      lineCount: state.text.lines,
      dirty: isDirty(state),
      readOnly: state.readOnly,
      recoveredFromStore: loaded.recoveredFromStore,
      selection,
    };
  }

  createUntitled(initialContent = ""): OpenFileResult {
    const uri = `untitled:${crypto.randomUUID()}` as DocumentUri;
    const state = createDocumentState({
      uri,
      loadId: crypto.randomUUID(),
      content: initialContent,
      knownFileText: "",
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
    this.emit({ kind: "active_buffer_changed", uri });
    return {
      uri,
      loadId: state.loadId,
      rev: state.rev,
      lineCount: state.text.lines,
      dirty: isDirty(state),
      readOnly: state.readOnly,
      recoveredFromStore: false,
      selection,
    };
  }

  closeBuffer(uri: DocumentUri): void {
    const canonicalUri = this.resolveBufferUri(uri);
    this.stopWatchingFile(canonicalUri);
    this.buffers.delete(canonicalUri);
    this.store.deleteRecoveryBuffer(canonicalUri);
    if (this.activeUri === canonicalUri) {
      this.activeUri = this.buffers.keys().next().value;
    }
  }

  listUnsavedWork(): readonly UnsavedWork[] {
    return this.store.listUnsavedWork().filter((work) => !this.isOpenOrOpening(work.uri));
  }

  discardUnsavedWork(uri: DocumentUri): void {
    const canonicalUri = this.resolveBufferUri(uri);
    if (this.isOpenOrOpening(canonicalUri)) {
      throw new Error(`Buffer is open, close it to discard its unsaved work: ${uri}`);
    }
    this.store.deleteRecoveryBuffer(canonicalUri);
  }

  private isOpenOrOpening(uri: DocumentUri): boolean {
    return this.buffers.has(uri) || this.inFlightOpens.has(uri);
  }

  getBufferSnapshot(uri: DocumentUri): BufferSnapshot | undefined {
    const state = this.buffers.get(this.resolveBufferUri(uri));
    if (!state) {
      return undefined;
    }
    return {
      summary: summarizeBuffer(state),
      content: state.text.toString(),
      selection: state.sessions[HUMAN_ACTOR_ID]?.selection ?? createSelection(0, 0),
      diskConflictContent: state.diskConflict?.diskText.toString(),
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
    readonly loadId: string;
    readonly baseRev: number;
    readonly edits: readonly StructuredBufferEdit[];
  }): BufferEditOutcome {
    const state = this.requireBuffer(options.uri);
    const mutated = applyStructuredEditToState(state, options);
    if (mutated.nextState && mutated.commit) {
      this.commitState(mutated.nextState, mutated.commit);
    }
    return mutated.outcome;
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
    const mutated = applyRawChangesToState(state, options);
    if (mutated.nextState && mutated.commit) {
      this.commitState(mutated.nextState, mutated.commit);
    }
    return mutated.outcome;
  }

  async saveBuffer(
    uri: DocumentUri,
    options?: { readonly force?: boolean | undefined },
  ): Promise<SaveBufferResult> {
    const canonicalUri = this.resolveBufferUri(uri);
    return this.runFileOperationInTurn(canonicalUri, () =>
      this.performSaveBuffer(canonicalUri, options?.force === true),
    );
  }

  undo(uri: DocumentUri, actorId: ActorId = HUMAN_ACTOR_ID): BufferEditOutcome {
    const state = this.requireBuffer(uri);
    const mutated = applyUndoRedoToState(state, actorId, "undo");
    if (mutated.nextState && mutated.commit) {
      this.commitState(mutated.nextState, mutated.commit);
    }
    return mutated.outcome;
  }

  redo(uri: DocumentUri, actorId: ActorId = HUMAN_ACTOR_ID): BufferEditOutcome {
    const state = this.requireBuffer(uri);
    const mutated = applyUndoRedoToState(state, actorId, "redo");
    if (mutated.nextState && mutated.commit) {
      this.commitState(mutated.nextState, mutated.commit);
    }
    return mutated.outcome;
  }

  async resolveDiskConflict(
    uri: DocumentUri,
    resolution: "keep_buffer" | "reload_disk",
  ): Promise<OpenBufferSummary> {
    const state = this.requireBuffer(uri);
    if (resolution === "keep_buffer") {
      const nextState = resolveDiskConflictKeepBuffer(state);
      this.storeStateWithoutCommit(state, nextState);
      return summarizeBuffer(nextState);
    }
    return this.runFileOperationInTurn(state.uri, () => this.performReloadFromDisk(state.uri));
  }

  private async performReloadFromDisk(uri: DocumentUri): Promise<OpenBufferSummary> {
    const loadIdWhenAsked = this.buffers.get(uri)?.loadId;
    const filePath = documentUriToFilePath(uri);
    const freshDisk = filePath ? await tryReadDiskFile(this.diskFiles, filePath) : undefined;
    const latest = this.requireBuffer(uri);
    if (latest.loadId !== loadIdWhenAsked) {
      return summarizeBuffer(latest);
    }
    const outcome = freshDisk
      ? replaceTextWithDiskContent(latest, freshDisk.rawContent, Date.now(), {
          hasBom: freshDisk.hasBom,
          readOnly: freshDisk.readOnly,
        })
      : resolveDiskConflictReload(latest);
    if (outcome.kind === "applied") {
      this.commitState(outcome.state, outcome.commit);
    } else {
      this.storeStateWithoutCommit(latest, outcome.state);
    }
    return summarizeBuffer(outcome.state);
  }

  updateSelection(uri: DocumentUri, actorId: ActorId, selection: SelectionRange): void {
    const state = this.requireBuffer(uri);
    const nextState = updateActorSelection(state, actorId, selection);
    this.buffers.set(state.uri, nextState);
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
    const canonicalUri = this.resolveBufferUri(uri);
    return this.runFileOperationInTurn(canonicalUri, () => this.performDiskSync(canonicalUri));
  }

  private runFileOperationInTurn<Result>(
    uri: DocumentUri,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    const previous = this.fileOperationQueues.get(uri);
    const current = previous ? previous.catch(() => undefined).then(operation) : operation();
    this.fileOperationQueues.set(uri, current);
    const forgetWhenLast = (): void => {
      if (this.fileOperationQueues.get(uri) === current) {
        this.fileOperationQueues.delete(uri);
      }
    };
    current.then(forgetWhenLast, forgetWhenLast);
    return current;
  }

  close(): void {
    for (const stopWatch of this.watchCleanups.values()) {
      stopWatch();
    }
    this.watchCleanups.clear();
    this.watcher?.close();
    this.database.close();
  }

  private restoreDirtyUntitledBuffers(): void {
    for (const record of this.store.listDirtyRecoveryBuffers()) {
      if (!record.uri.startsWith("untitled:")) {
        continue;
      }
      const state = createDocumentState({
        uri: record.uri,
        loadId: crypto.randomUUID(),
        content: record.content,
        lineEnding: record.lineEnding,
        hasBom: record.hasBom,
        knownFileText: record.knownFileText,
        initialRev: record.rev,
      });
      this.buffers.set(record.uri, state);
    }
  }

  private resolveBufferUri(uri: DocumentUri): DocumentUri {
    if (this.buffers.has(uri)) {
      return uri;
    }
    const filePath = documentUriToFilePath(uri);
    return filePath ? filePathToDocumentUri(filePath) : uri;
  }

  private requireBuffer(uri: DocumentUri): DocumentState {
    const canonicalUri = this.resolveBufferUri(uri);
    const state = this.buffers.get(canonicalUri);
    if (!state) {
      throw new Error(`Buffer is not open: ${uri}`);
    }
    return state;
  }

  private async loadOrGetFileBuffer(
    uri: DocumentUri,
    filePath: string,
  ): Promise<{ readonly state: DocumentState; readonly recoveredFromStore: boolean }> {
    const existing = this.buffers.get(uri);
    if (existing) {
      return { state: existing, recoveredFromStore: false };
    }
    const pending = this.inFlightOpens.get(uri);
    if (pending) {
      return pending;
    }
    const task = this.loadFileBufferFromDisk(uri, filePath).finally(() => {
      this.inFlightOpens.delete(uri);
    });
    this.inFlightOpens.set(uri, task);
    return task;
  }

  private async loadFileBufferFromDisk(
    uri: DocumentUri,
    filePath: string,
  ): Promise<{ readonly state: DocumentState; readonly recoveredFromStore: boolean }> {
    this.startWatchingFile(uri, filePath);
    const loaded = await loadInitialFileState(this.store, this.diskFiles, uri, filePath).catch(
      (error: unknown) => {
        this.stopWatchingFile(uri);
        throw error;
      },
    );
    this.buffers.set(uri, loaded.state);
    persistDocumentRecovery(this.store, loaded.state);
    return { state: loaded.state, recoveredFromStore: loaded.recoveredFromStore };
  }

  private async performSaveBuffer(uri: DocumentUri, force: boolean): Promise<SaveBufferResult> {
    const filePath = documentUriToFilePath(uri);
    if (!filePath) {
      throw new Error(`Cannot save non-file buffer ${uri} without a path.`);
    }
    return executeSafeBufferSave({
      diskFiles: this.diskFiles,
      uri,
      filePath,
      force,
      getLatestState: () => this.buffers.get(uri),
      onConflictDetected: (diskText, detectedAtMs, readOnly) => {
        this.startWatchingFile(uri, filePath);
        const latest = this.buffers.get(uri);
        if (!latest) return;
        const conflicted: DocumentState = {
          ...latest,
          diskConflict: { diskText, detectedAtMs, readOnly },
        };
        this.buffers.set(uri, conflicted);
        persistDocumentRecovery(this.store, conflicted);
        this.emit({ kind: "disk_conflict", uri, detectedAtMs });
      },
      onSavedState: (updatedState) => {
        this.startWatchingFile(uri, filePath);
        this.buffers.set(uri, updatedState);
        persistDocumentRecovery(this.store, updatedState);
        this.emit({
          kind: "buffer_saved",
          uri,
          rev: updatedState.rev,
          dirty: isDirty(updatedState),
        });
      },
    });
  }

  private async performDiskSync(uri: DocumentUri): Promise<void> {
    await this.inFlightOpens.get(uri)?.catch(() => undefined);
    const state = this.buffers.get(uri);
    const filePath = state ? documentUriToFilePath(uri) : undefined;
    const diskFile = filePath ? await tryReadDiskFile(this.diskFiles, filePath) : undefined;
    const latestState = diskFile ? this.buffers.get(uri) : undefined;
    if (!diskFile || !latestState || latestState.loadId !== state?.loadId) {
      return;
    }
    const outcome = applyDiskUpdate(latestState, diskFile.rawContent, Date.now(), {
      hasBom: diskFile.hasBom,
      readOnly: diskFile.readOnly,
    });
    if (outcome.kind === "applied") {
      this.commitState(outcome.state, outcome.commit);
    } else if (outcome.kind === "conflict") {
      this.buffers.set(uri, outcome.state);
      persistDocumentRecovery(this.store, outcome.state);
      this.emit({
        kind: "disk_conflict",
        uri,
        detectedAtMs: outcome.state.diskConflict?.detectedAtMs ?? Date.now(),
      });
    } else if (outcome.state !== latestState) {
      this.storeStateWithoutCommit(latestState, outcome.state);
    }
  }

  private commitState(state: DocumentState, commit: RevisionCommit): void {
    const previous = this.buffers.get(state.uri);
    this.buffers.set(state.uri, state);
    persistCommitForRecovery(this.store, previous, state, commit);
    this.emit({
      kind: "buffer_committed",
      uri: state.uri,
      rev: commit.rev,
      actorId: commit.actorId,
      clientEditId: commit.clientEditId,
      changes: commit.changes,
      dirty: isDirty(state),
      readOnly: state.readOnly,
      hasDiskConflict: state.diskConflict !== undefined,
      humanSelection: state.sessions[HUMAN_ACTOR_ID]?.selection ?? createSelection(0, 0),
    });
  }

  private storeStateWithoutCommit(previous: DocumentState, next: DocumentState): void {
    this.buffers.set(next.uri, next);
    persistDocumentRecovery(this.store, next);
    const hadDiskConflict = previous.diskConflict !== undefined;
    const hasDiskConflict = next.diskConflict !== undefined;
    const nextDirty = isDirty(next);
    if (
      isDirty(previous) !== nextDirty ||
      previous.readOnly !== next.readOnly ||
      hadDiskConflict !== hasDiskConflict
    ) {
      this.emit({
        kind: "buffer_status_changed",
        uri: next.uri,
        dirty: nextDirty,
        readOnly: next.readOnly,
        hasDiskConflict,
      });
    }
  }

  private persistBuffer(state: DocumentState): void {
    persistDocumentRecovery(this.store, state);
  }

  private startWatchingFile(uri: DocumentUri, filePath: string): void {
    if (!this.watchFile || this.watchCleanups.has(uri)) {
      return;
    }
    try {
      const stop = this.watchFile(filePath, () => {
        void this.syncFileFromDisk(uri).catch(() => undefined);
      });
      this.watchCleanups.set(uri, stop);
    } catch (error) {
      if (!isMissingFileError(error)) {
        throw error;
      }
    }
  }

  private stopWatchingFile(uri: DocumentUri): void {
    this.watchCleanups.get(uri)?.();
    this.watchCleanups.delete(uri);
  }

  private emit(event: AuthorityEvent): void {
    for (const listener of this.subscribers) {
      listener(event);
    }
  }
}
