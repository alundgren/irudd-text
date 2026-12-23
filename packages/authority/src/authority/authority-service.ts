import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import {
  HUMAN_ACTOR_ID,
  RopeText,
  applyDiskUpdate,
  createDocumentState,
  createSelection,
  isDirty,
  isInFolder,
  markDocumentSavedAt,
  replaceTextWithDiskContent,
  resolveDiskConflictKeepBuffer,
  resolveDiskConflictReload,
  updateActorSelection,
  uriAfterMove,
  type ActorId,
  type DocumentState,
  type DocumentUri,
  type FileMove,
  type RevisionCommit,
  type SelectionRange,
  type TextChange,
  type ViewportSnapshot,
} from "@irudd-text/core";
import { AuthorityError, requestCancelled, toFileError } from "../authority-error.ts";
import {
  DirectoryReader,
  inspectFolder,
  type InspectedFolder,
  type ReadDirectoryOptions,
  type ReadDirectoryResult,
} from "../fs/directory-reader.ts";
import { DirectoryWatcher } from "../fs/directory-watcher.ts";
import { DiskWatcher } from "../fs/disk-watcher.ts";
import {
  createFileOnDisk,
  createFolderOnDisk,
  findEntryOnDisk,
  findNewPlace,
  renameOnDisk,
  requireNothingAt,
  type EntryOnDisk,
} from "../fs/entry-changes.ts";
import {
  nodeDiskFiles,
  writeDiskFileAtomic,
  type DiskFiles,
  type WatchFile,
} from "../fs/file-io.ts";
import { listFolderFiles } from "../fs/folder-files.ts";
import { searchFolder, type FolderSearchOptions } from "../fs/folder-search.ts";
import {
  canonicalizeFilePath,
  comparablePath,
  documentUriToFilePath,
  filePathToDocumentUri,
  normalizeTargetToFilePath,
} from "../fs/uri.ts";
import type {
  BufferReadResult,
  BufferSnapshot,
  FolderSearchParams,
  FolderSearchResult,
  PersistedFolderRecord,
  StructuredBufferEdit,
  UnsavedWork,
} from "../ipc/authority-api.ts";
import { Desk } from "../desk/desk.ts";
import {
  WindowRequests,
  type WindowAction,
  type WindowOutcome,
  type WindowRequest,
} from "../desk/window-actions.ts";
import { DeskStore } from "../persistence/desk-store.ts";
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
  type LoadedFile,
} from "./buffer-file-ops.ts";
import type {
  AuthorityEvent,
  AuthorityOptions,
  BufferEditOutcome,
  EditorStateSnapshot,
  FolderFiles,
  OpenBufferSummary,
  OpenFileResult,
  SaveBufferResult,
} from "./authority-types.ts";
import { formatBufferRead } from "./buffer-read.ts";

export type {
  AuthorityEvent,
  AuthorityOptions,
  BufferEditOutcome,
  DirectoryEntry,
  EditorStateSnapshot,
  FolderFiles,
  OpenBufferSummary,
  OpenFileResult,
  ReadDirectoryResult,
  SaveBufferResult,
} from "./authority-types.ts";

function bufferNotOpen(uri: DocumentUri): AuthorityError {
  return new AuthorityError({
    code: "buffer_not_open",
    message: `Buffer is not open: ${uri}`,
  });
}

function directoryKey(directoryPath: string): string {
  return comparablePath(canonicalizeFilePath(directoryPath));
}

function describeOpened(
  state: DocumentState,
  {
    selection = createSelection(0, 0),
    recoveredFromStore = false,
  }: { readonly selection?: SelectionRange; readonly recoveredFromStore?: boolean } = {},
): OpenFileResult {
  return { ...summarizeBuffer(state), recoveredFromStore, selection };
}

const resolveFileTarget = Effect.fnUntraced(function* (
  pathOrUri: string,
): Effect.fn.Return<string, AuthorityError> {
  const filePath = yield* Effect.try({
    try: () => normalizeTargetToFilePath(pathOrUri),
    catch: toFileError,
  });
  if (!filePath) {
    return yield* new AuthorityError({
      code: "invalid_target",
      message: `Unsupported file target: ${pathOrUri}`,
    });
  }
  return filePath;
});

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

interface OpenFileOptions {
  readonly line?: number | undefined;
  readonly column?: number | undefined;
  readonly activate?: boolean | undefined;
}

export class AuthorityService {
  readonly desk: Desk;
  private readonly agentsUsingBuffer = new Map<DocumentUri, Set<ActorId>>();
  private readonly database: StateDatabase;
  private readonly store: RecoveryStore;
  private readonly folderStore: FolderStore;
  private readonly diskFiles: DiskFiles;
  private readonly watchFile: WatchFile | undefined;
  private readonly moveToTrash: AuthorityOptions["moveToTrash"];
  private readonly directoryReader = new DirectoryReader();
  private readonly directoryWatcher: DirectoryWatcher | undefined;
  private readonly watchCleanups = new Map<DocumentUri, () => void>();
  private readonly directoryWatchCleanups = new Map<string, () => void>();
  private readonly buffers = new Map<DocumentUri, DocumentState>();
  private readonly folders = new Map<string, PersistedFolderRecord>();
  private readonly subscribers = new Set<(event: AuthorityEvent) => void>();
  private readonly scope = Scope.makeUnsafe();
  private readonly workScope: Scope.Closeable;
  private readonly loadsInProgress: FiberMap.FiberMap<DocumentUri, LoadedFile, AuthorityError>;
  private readonly fileTurns = new Map<DocumentUri, Semaphore.Semaphore>();
  private readonly movedUris = new Map<DocumentUri, DocumentUri>();
  private activeUri: DocumentUri | undefined;
  private windowAttached = false;
  private readonly windowRequests = new WindowRequests((requestId, request) =>
    this.emit({ kind: "window_requested", requestId, request }),
  );
  private viewport: ViewportSnapshot | undefined;

  constructor(options: AuthorityOptions) {
    this.database = new StateDatabase(path.join(options.stateDir, "authority.sqlite"));
    this.store = new RecoveryStore(this.database);
    this.folderStore = new FolderStore(this.database);
    this.diskFiles = options.diskFiles ?? nodeDiskFiles;
    this.moveToTrash = options.moveToTrash;
    const watcher =
      options.enableDiskWatcher === false || options.watchFile
        ? undefined
        : new DiskWatcher({ debounceMs: options.watcherDebounceMs });
    this.directoryWatcher =
      options.enableDiskWatcher === false
        ? undefined
        : new DirectoryWatcher({ debounceMs: options.watcherDebounceMs });
    this.watchFile =
      options.watchFile ??
      (watcher ? (filePath, onChange) => watcher.watchFile(filePath, onChange) : undefined);
    this.onClose(() => this.database.close());
    this.onClose(() => this.directoryReader.close());
    this.onClose(() => {
      for (const uri of this.watchCleanups.keys()) {
        this.stopWatchingFile(uri);
      }
      for (const stop of this.directoryWatchCleanups.values()) {
        stop();
      }
      this.directoryWatchCleanups.clear();
      watcher?.close();
      this.directoryWatcher?.close();
    });
    this.workScope = Scope.forkUnsafe(this.scope, "parallel");
    this.loadsInProgress = Effect.runSync(
      FiberMap.make<DocumentUri, LoadedFile, AuthorityError>().pipe(Scope.provide(this.workScope)),
    );
    for (const folder of this.folderStore.listFolders()) {
      this.folders.set(folder.folderId, folder);
    }
    this.restoreDirtyUntitledBuffers();
    this.desk = new Desk({
      store: new DeskStore(this.database),
      emit: (event) => this.emit(event),
      openForAgent: async (actorId, filePath) =>
        (await this.openFileAs(actorId, filePath, { activate: false })).uri,
      getText: (uri) => this.buffers.get(uri)?.text,
      listFolders: () => [...this.folders.values()],
    });
    this.onClose(() => this.desk.close());
  }

  subscribe(listener: (event: AuthorityEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  openFolder(folderPath: string): Promise<PersistedFolderRecord> {
    return this.run(
      inspectFolder(folderPath).pipe(Effect.map((inspected) => this.rememberFolder(inspected))),
    );
  }

  private rememberFolder(inspected: InspectedFolder): PersistedFolderRecord {
    const existing = this.folderStore.getFolderByRootUri(inspected.rootUri);
    const record: PersistedFolderRecord = {
      folderId: existing?.folderId ?? crypto.randomUUID(),
      rootUri: inspected.rootUri,
      rootPath: inspected.rootPath,
      openedAtMs: Date.now(),
    };
    this.folderStore.upsertFolder(record);
    this.folders.set(record.folderId, record);
    this.desk.folderOpened(record.folderId);
    this.emit({ kind: "folder_opened", folder: record });
    return record;
  }

  getExpandedPaths(folderId: string): readonly string[] {
    this.requireFolder(folderId);
    return this.folderStore.readExpandedPaths(folderId);
  }

  saveExpandedPaths(folderId: string, expandedPaths: readonly string[]): void {
    this.requireFolder(folderId);
    this.folderStore.saveExpandedPaths(folderId, expandedPaths);
  }

  private requireFolder(folderId: string): void {
    if (!this.folders.has(folderId)) {
      throw new AuthorityError({
        code: "invalid_target",
        message: `Folder is not open: ${folderId}`,
      });
    }
  }

  readDirectory(
    directoryPath: string,
    options?: ReadDirectoryOptions,
    signal?: AbortSignal,
  ): Promise<ReadDirectoryResult> {
    return this.runCancellable(this.directoryReader.readPage(directoryPath, options), signal);
  }

  listFolderFiles(folderPath: string, limit?: number): Promise<FolderFiles> {
    return this.run(listFolderFiles(folderPath, limit));
  }

  createFile(folderPath: string, name: string, actorId: ActorId): Promise<OpenFileResult> {
    return this.run(createFileOnDisk(folderPath, name)).then(({ path: filePath }) =>
      this.openFileAs(actorId, filePath),
    );
  }

  async createFolder(folderPath: string, name: string): Promise<EntryOnDisk> {
    const created = await this.run(createFolderOnDisk(folderPath, name));
    if (this.windowAttached) {
      const place = { uri: created.uri, isFolder: true };
      this.askWindow({ kind: "show_in_file_list", place }).catch(() => undefined);
    }
    return created;
  }

  renameEntry(entryPath: string, name: string): Promise<EntryOnDisk> {
    return this.run(
      this.findChangeableEntry(entryPath).pipe(
        Effect.flatMap((entry) =>
          findNewPlace(entry, name).pipe(
            Effect.flatMap((renamed) => this.moveEntry(entry, renamed)),
          ),
        ),
      ),
    );
  }

  private moveEntry(
    entry: EntryOnDisk,
    renamed: EntryOnDisk,
  ): Effect.Effect<EntryOnDisk, AuthorityError> {
    if (renamed.uri === entry.uri) {
      return Effect.succeed(entry);
    }
    if (this.openUrisAt(renamed.uri).length > 0) {
      return Effect.fail(
        new AuthorityError({
          code: "buffer_still_open",
          message: `${renamed.path} is still open. Close it first, or choose another name.`,
        }),
      );
    }
    const moved = renameOnDisk(entry, renamed).pipe(
      Effect.andThen(Effect.sync(() => this.followMove({ from: entry.uri, to: renamed.uri }))),
    );
    return this.withoutWatchingFilesAt(entry.uri, moved).pipe(Effect.as(renamed));
  }

  deleteEntry(entryPath: string): Promise<void> {
    return this.run(
      this.findChangeableEntry(entryPath).pipe(
        Effect.flatMap((entry) => {
          const deleted = this.putInTrash(entry.path).pipe(
            Effect.andThen(Effect.sync(() => this.letGoOfDeleted(entry.uri))),
          );
          return this.withoutWatchingFilesAt(entry.uri, deleted);
        }),
      ),
    );
  }

  private putInTrash(entryPath: string): Effect.Effect<void, AuthorityError> {
    return this.moveToTrash
      ? Effect.tryPromise({ try: () => this.moveToTrash!(entryPath), catch: toFileError })
      : Effect.fail(
          new AuthorityError({
            code: "trash_unavailable",
            message: "Nothing can be deleted while the irudd-text window is closed.",
          }),
        );
  }

  private findChangeableEntry(entryPath: string): Effect.Effect<EntryOnDisk, AuthorityError> {
    return findEntryOnDisk(entryPath).pipe(
      Effect.filterOrFail(
        ({ uri }) => !this.isOrHoldsOpenFolder(uri),
        () =>
          new AuthorityError({
            code: "invalid_target",
            message: "The folder that is open in the window cannot be renamed or deleted.",
          }),
      ),
    );
  }

  private isOrHoldsOpenFolder(uri: DocumentUri): boolean {
    const folderId = this.desk.currentStrip?.folderId;
    const rootUri = folderId ? this.folders.get(folderId)?.rootUri : undefined;
    return rootUri !== undefined && (rootUri === uri || isInFolder(rootUri, uri));
  }

  private openUrisAt(entryUri: DocumentUri): readonly DocumentUri[] {
    return [...this.buffers.keys()]
      .filter((uri) => uri === entryUri || isInFolder(uri, entryUri))
      .sort();
  }

  private withoutWatchingFilesAt(
    entryUri: DocumentUri,
    change: Effect.Effect<void, AuthorityError>,
  ): Effect.Effect<void, AuthorityError> {
    const uris = this.openUrisAt(entryUri);
    const unwatched = Effect.suspend(() => {
      uris.forEach((uri) => this.stopWatchingFile(uri));
      return change;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => uris.forEach((uri) => this.watchAgain(this.resolveBufferUri(uri)))),
      ),
    );
    return uris.reduce(
      (inTurn, uri) => this.inFileTurn(uri, inTurn),
      Effect.uninterruptible(unwatched),
    );
  }

  private watchAgain(uri: DocumentUri): void {
    const filePath = this.buffers.has(uri) ? documentUriToFilePath(uri) : undefined;
    if (filePath) {
      this.startWatchingFile(uri, filePath);
      void this.syncFileFromDisk(uri).catch(() => undefined);
    }
  }

  private followMove(move: FileMove): void {
    this.store.moveRecoveryBuffers(move);
    for (const uri of this.openUrisAt(move.from)) {
      this.moveBuffer(uri, uriAfterMove(uri, move));
    }
    this.activeUri = this.activeUri && uriAfterMove(this.activeUri, move);
    this.viewport = this.viewport && {
      ...this.viewport,
      uri: uriAfterMove(this.viewport.uri, move),
    };
    for (const folder of this.folders.values()) {
      this.moveKnownFolder(folder, uriAfterMove(folder.rootUri, move));
    }
    this.emit({ kind: "entry_moved", move, folders: [...this.folders.values()] });
    this.desk.entryMoved(move);
  }

  private moveBuffer(uri: DocumentUri, movedUri: DocumentUri): void {
    const state = this.buffers.get(uri);
    if (!state) {
      return;
    }
    this.buffers.delete(uri);
    this.buffers.set(movedUri, { ...state, uri: movedUri });
    this.movedUris.delete(movedUri);
    this.movedUris.set(uri, movedUri);
    const agents = this.agentsUsingBuffer.get(uri);
    if (agents) {
      this.agentsUsingBuffer.delete(uri);
      this.agentsUsingBuffer.set(movedUri, agents);
    }
  }

  private moveKnownFolder(folder: PersistedFolderRecord, rootUri: DocumentUri): void {
    const rootPath = documentUriToFilePath(rootUri);
    if (rootUri !== folder.rootUri && rootPath) {
      const moved = { ...folder, rootUri, rootPath };
      this.folders.set(folder.folderId, moved);
      this.folderStore.moveFolder(moved);
    }
  }

  private letGoOfDeleted(entryUri: DocumentUri): void {
    for (const uri of this.openUrisAt(entryUri)) {
      const state = this.requireBuffer(uri);
      const withoutFile = { ...state, knownFileText: RopeText.of(""), diskConflict: undefined };
      if (isDirty(state) && isDirty(withoutFile)) {
        this.storeStateWithoutCommit(state, withoutFile);
      } else {
        this.closeBuffer(uri);
      }
    }
    this.emit({ kind: "entry_deleted", entryUri });
  }

  async showInFileList(targetPath: string): Promise<void> {
    const place = await this.run(
      resolveFileTarget(targetPath).pipe(
        Effect.flatMap((filePath) =>
          Effect.tryPromise({ try: () => fs.stat(filePath), catch: toFileError }).pipe(
            Effect.map((stats) => ({
              uri: filePathToDocumentUri(filePath),
              isFolder: stats.isDirectory(),
            })),
          ),
        ),
      ),
    );
    await this.askWindow({ kind: "show_in_file_list", place });
  }

  async actInWindow(action: WindowAction): Promise<void> {
    await this.askWindow(this.withCurrentUris(action));
  }

  async takeWindowPicture(): Promise<string> {
    const { picturePath } = await this.askWindow({ kind: "take_picture" });
    if (picturePath === undefined) {
      throw new AuthorityError({
        code: "window_refused",
        message: "The window could not be pictured.",
      });
    }
    return picturePath;
  }

  windowAnswered(requestId: string, outcome: WindowOutcome): void {
    this.windowRequests.finish(requestId, outcome);
  }

  private withCurrentUris(action: WindowAction): WindowAction {
    if (action.kind === "put_beside") {
      return {
        ...action,
        uri: this.resolveBufferUri(action.uri),
        beside: this.resolveBufferUri(action.beside),
      };
    }
    if (action.kind === "move") {
      return {
        ...action,
        uri: this.resolveBufferUri(action.uri),
        after: action.after && this.resolveBufferUri(action.after),
      };
    }
    return "uri" in action ? { ...action, uri: this.resolveBufferUri(action.uri) } : action;
  }

  private askWindow(request: WindowRequest): Promise<WindowOutcome> {
    return this.windowAttached
      ? this.windowRequests.ask(request)
      : Promise.reject(
          new AuthorityError({ code: "invalid_target", message: "No window is open." }),
        );
  }

  watchDirectory(directoryPath: string, rootPath?: string): Promise<{ readonly path: string }> {
    return this.run(
      inspectFolder(directoryPath).pipe(
        Effect.map((inspected) => {
          this.startWatchingDirectory(inspected, rootPath);
          return { path: inspected.rootPath };
        }),
      ),
    );
  }

  unwatchDirectory(directoryPath: string): void {
    if (!path.isAbsolute(directoryPath)) {
      return;
    }
    const key = directoryKey(directoryPath);
    const stop = this.directoryWatchCleanups.get(key);
    if (stop) {
      stop();
      this.directoryWatchCleanups.delete(key);
    }
  }

  searchFolder(
    params: FolderSearchParams,
    options?: FolderSearchOptions,
  ): Promise<FolderSearchResult> {
    return this.run(
      searchFolder(
        params,
        () => [...this.buffers.values()].filter((state) => isDirty(state)),
        options,
      ),
    );
  }

  openFile(pathOrUri: string, options?: OpenFileOptions): Promise<OpenFileResult> {
    return this.run(
      resolveFileTarget(pathOrUri).pipe(
        Effect.flatMap((filePath) => {
          const uri = filePathToDocumentUri(filePath);
          return this.loadOrGetFileBuffer(uri, filePath).pipe(
            Effect.map((loaded) => this.showOpenedFile(uri, loaded, options)),
          );
        }),
      ),
    );
  }

  private showOpenedFile(
    uri: DocumentUri,
    loaded: LoadedFile,
    options?: OpenFileOptions,
  ): OpenFileResult {
    let state = this.buffers.get(uri) ?? loaded.state;

    const selection = computePositionOffset(state, options?.line, options?.column);
    if (options?.line !== undefined) {
      state = updateActorSelection(state, HUMAN_ACTOR_ID, selection);
      this.buffers.set(uri, state);
    }

    if (options?.activate !== false) {
      this.activeUri = uri;
      this.emit({
        kind: "active_buffer_changed",
        uri,
        line: options?.line,
        column: options?.column,
      });
    }

    return describeOpened(state, { selection, recoveredFromStore: loaded.recoveredFromStore });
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
    this.emit({ kind: "active_buffer_changed", uri });
    return describeOpened(state);
  }

  closeBuffer(uri: DocumentUri): void {
    const canonicalUri = this.resolveBufferUri(uri);
    this.stopWatchingFile(canonicalUri);
    this.buffers.delete(canonicalUri);
    this.store.deleteRecoveryBuffer(canonicalUri);
    this.agentsUsingBuffer.delete(canonicalUri);
    this.forgetEarlierUrisOf(canonicalUri);
    this.desk.saveMovedPlaces(canonicalUri);
    if (this.activeUri === canonicalUri) {
      this.activeUri = this.buffers.keys().next().value;
    }
    this.emit({ kind: "buffer_closed", uri: canonicalUri });
  }

  private forgetEarlierUrisOf(uri: DocumentUri): void {
    for (const [earlier, movedUri] of this.movedUris) {
      if (movedUri === uri) {
        this.movedUris.delete(earlier);
        this.forgetEarlierUrisOf(earlier);
      }
    }
  }

  leaveBuffer(uri: DocumentUri): void {
    const state = this.buffers.get(this.resolveBufferUri(uri));
    if (state && !isDirty(state) && !this.agentsUsingBuffer.has(state.uri)) {
      this.closeBuffer(state.uri);
    }
  }

  async openFileAs(
    actorId: ActorId,
    pathOrUri: string,
    options?: OpenFileOptions,
  ): Promise<OpenFileResult> {
    const opened = await this.openFile(pathOrUri, options);
    if (actorId !== HUMAN_ACTOR_ID) {
      this.rememberAgentUse(opened.uri, actorId);
    }
    return opened;
  }

  agentDisconnected(actorId: ActorId): void {
    for (const [uri, agents] of this.agentsUsingBuffer) {
      agents.delete(actorId);
      if (agents.size === 0) {
        this.agentsUsingBuffer.delete(uri);
      }
    }
    this.desk.agentDisconnected(actorId);
  }

  private rememberAgentUse(uri: DocumentUri, actorId: ActorId): void {
    const agents = this.agentsUsingBuffer.get(uri) ?? new Set();
    this.agentsUsingBuffer.set(uri, agents.add(actorId));
  }

  saveUntitledAs(
    uri: DocumentUri,
    targetPath: string,
    { mayReplace = true }: { readonly mayReplace?: boolean | undefined } = {},
  ): Promise<OpenFileResult> {
    return this.run(
      resolveFileTarget(targetPath).pipe(
        Effect.tap((filePath) => (mayReplace ? Effect.void : requireNothingAt(filePath))),
        Effect.flatMap((filePath) => this.writeUntitledTo(uri, filePath)),
      ),
    );
  }

  private readonly writeUntitledTo = Effect.fnUntraced(function* (
    this: AuthorityService,
    uri: DocumentUri,
    filePath: string,
  ): Effect.fn.Return<OpenFileResult, AuthorityError> {
    const targetUri = filePathToDocumentUri(filePath);
    let writtenRev: number | undefined;
    for (;;) {
      if (this.isOpenOrOpening(targetUri)) {
        return yield* new AuthorityError({
          code: "buffer_still_open",
          message: `${filePath} is already open. Close it first, or choose another name.`,
        });
      }
      const state = this.buffers.get(uri);
      if (!state) {
        return yield* bufferNotOpen(uri);
      }
      if (state.rev === writtenRev) {
        this.followMove({ from: uri, to: targetUri });
        const named = markDocumentSavedAt({ ...state, uri: targetUri }, state.text);
        this.recordSaved(named, filePath);
        return describeOpened(named);
      }
      writtenRev = state.rev;
      yield* writeDiskFileAtomic(
        filePath,
        state.text.toString(),
        { lineEnding: state.lineEnding, hasBom: state.hasBom },
        this.diskFiles,
      );
    }
  });

  listUnsavedWork(): readonly UnsavedWork[] {
    return this.store
      .listUnsavedWork()
      .map((work) => ({ ...work, isOpen: this.isOpenOrOpening(work.uri) }));
  }

  discardUnsavedWork(uri: DocumentUri): void {
    const canonicalUri = this.resolveBufferUri(uri);
    if (this.isOpenOrOpening(canonicalUri)) {
      throw new AuthorityError({
        code: "buffer_still_open",
        message: `Buffer is open, close it to discard its unsaved work: ${uri}`,
      });
    }
    this.store.deleteRecoveryBuffer(canonicalUri);
  }

  private isOpenOrOpening(uri: DocumentUri): boolean {
    return this.buffers.has(uri) || this.loadInProgress(uri) !== undefined;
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

  saveBuffer(
    uri: DocumentUri,
    options?: { readonly force?: boolean | undefined },
  ): Promise<SaveBufferResult> {
    const canonicalUri = this.resolveBufferUri(uri);
    return this.run(
      this.inFileTurn(canonicalUri, this.performSaveBuffer(canonicalUri, options?.force === true)),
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
    return this.run(this.inFileTurn(state.uri, this.performReloadFromDisk(state.uri)));
  }

  private readonly performReloadFromDisk = Effect.fnUntraced(function* (
    this: AuthorityService,
    uri: DocumentUri,
  ): Effect.fn.Return<OpenBufferSummary, AuthorityError> {
    const loadIdWhenAsked = this.buffers.get(uri)?.loadId;
    const filePath = documentUriToFilePath(uri);
    const freshDisk = filePath ? yield* tryReadDiskFile(this.diskFiles, filePath) : undefined;
    const latest = this.buffers.get(uri);
    if (!latest) {
      return yield* bufferNotOpen(uri);
    }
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
  });

  updateSelection(uri: DocumentUri, actorId: ActorId, selection: SelectionRange): void {
    const state = this.requireBuffer(uri);
    const nextState = updateActorSelection(state, actorId, selection);
    this.buffers.set(state.uri, nextState);
  }

  attachWindow(): void {
    this.windowAttached = true;
  }

  updateViewport(snapshot: ViewportSnapshot): void {
    this.windowAttached = true;
    this.viewport = snapshot;
    this.activeUri = snapshot.uri;
  }

  detachWindow(): void {
    this.windowAttached = false;
    this.viewport = undefined;
    this.windowRequests.close();
  }

  getEditorState(): EditorStateSnapshot {
    return {
      folders: [...this.folders.values()],
      buffers: [...this.buffers.values()].map(summarizeBuffer),
      activeUri: this.activeUri,
      windowAttached: this.windowAttached,
      viewport: this.viewport,
      strip: this.desk.currentStrip,
    };
  }

  syncFileFromDisk(uri: DocumentUri): Promise<void> {
    const canonicalUri = this.resolveBufferUri(uri);
    return this.run(this.inFileTurn(canonicalUri, this.performDiskSync(canonicalUri)));
  }

  close(): Promise<void> {
    return Effect.runPromise(Scope.close(this.scope, Exit.void));
  }

  private onClose(release: () => void): void {
    Effect.runSync(Scope.addFinalizer(this.scope, Effect.sync(release)));
  }

  private run<Result>(operation: Effect.Effect<Result, AuthorityError>): Promise<Result> {
    return Effect.runPromise(
      Effect.forkIn(operation, this.workScope, { startImmediately: true }).pipe(
        Effect.flatMap(Fiber.join),
      ),
    );
  }

  private async runCancellable<Result>(
    operation: Effect.Effect<Result, AuthorityError>,
    signal: AbortSignal | undefined,
  ): Promise<Result> {
    const work = Effect.forkIn(operation, this.workScope, { startImmediately: true }).pipe(
      Effect.flatMap((fiber) =>
        Fiber.join(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber))),
      ),
    );
    try {
      return await Effect.runPromise(work, { signal });
    } catch (error) {
      throw signal?.aborted ? requestCancelled() : error;
    }
  }

  private inFileTurn<Result>(
    uri: DocumentUri,
    operation: Effect.Effect<Result, AuthorityError>,
  ): Effect.Effect<Result, AuthorityError> {
    const turn = this.fileTurns.get(uri) ?? Semaphore.makeUnsafe(1);
    this.fileTurns.set(uri, turn);
    return Semaphore.withPermit(turn, operation);
  }

  private startWatchingDirectory(inspected: InspectedFolder, rootPath?: string): void {
    if (!this.directoryWatcher) {
      return;
    }
    const key = directoryKey(inspected.rootPath);
    if (this.directoryWatchCleanups.has(key)) {
      return;
    }
    const watchRoot = this.resolveWatchRoot(inspected.rootPath, rootPath);
    const stop = this.directoryWatcher.watchDirectory(
      inspected.rootPath,
      () => {
        this.emit({
          kind: "directory_changed",
          path: inspected.rootPath,
          uri: inspected.rootUri,
        });
      },
      watchRoot,
    );
    this.directoryWatchCleanups.set(key, stop);
  }

  private resolveWatchRoot(directoryPath: string, explicitRoot?: string): string | undefined {
    if (explicitRoot !== undefined && path.isAbsolute(explicitRoot)) {
      return canonicalizeFilePath(explicitRoot);
    }
    const targetKey = directoryKey(directoryPath);
    let bestMatch: string | undefined;
    for (const folder of this.folders.values()) {
      const folderKey = directoryKey(folder.rootPath);
      const prefix = folderKey.endsWith(path.sep) ? folderKey : `${folderKey}${path.sep}`;
      if (targetKey === folderKey || targetKey.startsWith(prefix)) {
        if (bestMatch === undefined || folder.rootPath.length > bestMatch.length) {
          bestMatch = folder.rootPath;
        }
      }
    }
    return bestMatch;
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
    let known = filePath ? filePathToDocumentUri(filePath) : uri;
    for (
      let moved = this.movedUris.get(known);
      moved && !this.buffers.has(known);
      moved = this.movedUris.get(known)
    ) {
      known = moved;
    }
    return known;
  }

  private requireBuffer(uri: DocumentUri): DocumentState {
    const canonicalUri = this.resolveBufferUri(uri);
    const state = this.buffers.get(canonicalUri);
    if (!state) {
      throw bufferNotOpen(uri);
    }
    return state;
  }

  private loadOrGetFileBuffer(
    uri: DocumentUri,
    filePath: string,
  ): Effect.Effect<LoadedFile, AuthorityError> {
    return Effect.suspend(() => {
      const existing = this.buffers.get(uri);
      if (existing) {
        return Effect.succeed({ state: existing, recoveredFromStore: false });
      }
      const load = this.loadInProgress(uri);
      return load
        ? Fiber.join(load)
        : FiberMap.run(this.loadsInProgress, uri, this.loadFileBuffer(uri, filePath)).pipe(
            Effect.flatMap(Fiber.join),
          );
    });
  }

  private loadInProgress(uri: DocumentUri): Fiber.Fiber<LoadedFile, AuthorityError> | undefined {
    return Option.getOrUndefined(FiberMap.getUnsafe(this.loadsInProgress, uri));
  }

  private loadFileBuffer(
    uri: DocumentUri,
    filePath: string,
  ): Effect.Effect<LoadedFile, AuthorityError> {
    return Effect.try({
      try: () => this.startWatchingFile(uri, filePath),
      catch: toFileError,
    }).pipe(
      Effect.andThen(loadInitialFileState(this.store, this.diskFiles, uri, filePath)),
      Effect.tap((loaded) =>
        Effect.sync(() => {
          this.movedUris.delete(uri);
          this.buffers.set(uri, loaded.state);
          persistDocumentRecovery(this.store, loaded.state);
          this.desk.fileLoaded(uri, loaded.state.text);
        }),
      ),
      Effect.onError(() => Effect.sync(() => this.stopWatchingFile(uri))),
    );
  }

  private performSaveBuffer(
    uri: DocumentUri,
    force: boolean,
  ): Effect.Effect<SaveBufferResult, AuthorityError> {
    const filePath = documentUriToFilePath(uri);
    if (!filePath) {
      return Effect.fail(
        new AuthorityError({
          code: "invalid_target",
          message: `Cannot save non-file buffer ${uri} without a path.`,
        }),
      );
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
      onSavedState: (updatedState) => this.recordSaved(updatedState, filePath),
    });
  }

  private recordSaved(state: DocumentState, filePath: string): void {
    const { uri, rev } = state;
    this.startWatchingFile(uri, filePath);
    this.buffers.set(uri, state);
    persistDocumentRecovery(this.store, state);
    this.desk.saveMovedPlaces(uri);
    this.emit({ kind: "buffer_saved", uri, rev, dirty: isDirty(state) });
  }

  private readonly performDiskSync = Effect.fnUntraced(function* (
    this: AuthorityService,
    uri: DocumentUri,
  ): Effect.fn.Return<void, AuthorityError> {
    const load = this.loadInProgress(uri);
    if (load) {
      yield* Fiber.await(load);
    }
    const state = this.buffers.get(uri);
    const filePath = state ? documentUriToFilePath(uri) : undefined;
    const diskFile = filePath ? yield* tryReadDiskFile(this.diskFiles, filePath) : undefined;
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
  });

  private commitState(state: DocumentState, commit: RevisionCommit): void {
    const previous = this.buffers.get(state.uri);
    this.buffers.set(state.uri, state);
    persistCommitForRecovery(this.store, previous, state, commit);
    if (previous) {
      this.desk.fileChanged(state.uri, previous.text.length, commit.changes);
    }
    if (commit.actorId.startsWith("agent:")) {
      this.rememberAgentUse(state.uri, commit.actorId);
    }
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
      if (toFileError(error).code !== "file_not_found") {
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
