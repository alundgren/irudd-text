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
import { AuthorityError, toFileError } from "../authority-error.ts";
import { readChatDetails, sendToChat } from "../chats/t3-command.ts";
import { DiskWatcher } from "../fs/disk-watcher.ts";
import { waitForMacFolderPermission } from "../fs/folder-permission.ts";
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
import { searchFolder, type FolderSearchOptions } from "../fs/folder-search.ts";
import {
  canonicalPathToDocumentUri,
  documentUriToFilePath,
  filePathToDocumentUri,
  normalizeTargetToFilePath,
} from "../fs/uri.ts";
import type {
  BufferReadResult,
  BufferSnapshot,
  FolderSearchParams,
  FolderSearchResult,
  RecoveryStatus,
  StructuredBufferEdit,
  UnsavedWork,
} from "../ipc/authority-api.ts";
import { Desk } from "../desk/desk.ts";
import { Folders } from "../folders/folders.ts";
import type { PlaceInFileList } from "../window/window-actions.ts";
import { WindowLink } from "../window/window-link.ts";
import { BackgroundWork } from "./background-work.ts";
import { DeskStore } from "../persistence/desk-store.ts";
import { FolderStore } from "../persistence/folder-store.ts";
import { RecoveryStore, type PersistedRecoveryBuffer } from "../persistence/recovery-store.ts";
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

const MAX_INLINE_SNAPSHOT_CHARS = 2 * 1024 * 1024;
const PICTURE_WITHOUT_TEXT = /\.(?:png|jpe?g|gif|webp|avif|ico)$/i;

function isPictureWithoutText(uri: DocumentUri): boolean {
  return PICTURE_WITHOUT_TEXT.test(uri);
}

function bufferNotOpen(uri: DocumentUri): AuthorityError {
  return new AuthorityError({
    code: "buffer_not_open",
    message: `Buffer is not open: ${uri}`,
  });
}

function describeOpened(
  state: DocumentState,
  {
    selection = createSelection(0, 0),
    recoveredFromStore = false,
    snapshot,
  }: {
    readonly selection?: SelectionRange;
    readonly recoveredFromStore?: boolean;
    readonly snapshot?: BufferSnapshot | undefined;
  } = {},
): OpenFileResult {
  return {
    ...summarizeBuffer(state),
    recoveredFromStore,
    selection,
    ...(snapshot === undefined ? {} : { snapshot }),
  };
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
  readonly includeSnapshot?: boolean | undefined;
}

function kindInFileList(isFolder: boolean, isOpen: boolean): PlaceInFileList["kind"] {
  if (!isFolder) {
    return "file";
  }
  return isOpen ? "open_folder" : "closed_folder";
}

export class AuthorityService {
  readonly desk: Desk;
  readonly folders: Folders;
  readonly window = new WindowLink({
    emit: (event) => this.emit(event),
    currentUriOf: (uri) => this.resolveBufferUri(uri),
  });
  private readonly agentsUsingBuffer = new Map<DocumentUri, Set<ActorId>>();
  private readonly database: StateDatabase;
  private readonly store: RecoveryStore;
  private readonly diskFiles: DiskFiles;
  private readonly watchFile: WatchFile | undefined;
  private readonly watchesDisk: boolean;
  private readonly moveToTrash: AuthorityOptions["moveToTrash"];
  private readonly watchCleanups = new Map<DocumentUri, () => void>();
  private readonly buffers = new Map<DocumentUri, DocumentState>();
  private readonly subscribers = new Set<(event: AuthorityEvent) => void>();
  private readonly scope = Scope.makeUnsafe();
  private readonly work: BackgroundWork;
  private readonly loadsInProgress: FiberMap.FiberMap<DocumentUri, LoadedFile, AuthorityError>;
  private readonly fileTurns = new Map<DocumentUri, Semaphore.Semaphore>();
  private readonly movedUris = new Map<DocumentUri, DocumentUri>();
  private readonly pendingRecoverySync = new Set<DocumentUri>();
  private readonly movedClosedRecovery = new Map<DocumentUri, PersistedRecoveryBuffer>();
  private readonly dirtySinceMs = new Map<DocumentUri, number>();
  private activeUri: DocumentUri | undefined;

  constructor(options: AuthorityOptions) {
    this.database = new StateDatabase(path.join(options.stateDir, "authority.sqlite"));
    this.store = new RecoveryStore(this.database, {
      onWriteFailure: (uris) => {
        for (const uri of uris) {
          this.pendingRecoverySync.add(uri);
        }
      },
      onWriteSuccess: (uris) => {
        for (const uri of uris) {
          this.pendingRecoverySync.delete(uri);
        }
      },
    });
    const unsubscribeDatabaseStatus = this.database.onStatusChange((recovery) => {
      this.emit({ kind: "recovery_status_changed", recovery });
    });
    this.onClose(unsubscribeDatabaseStatus);
    this.database.registerRecoverySync(() => this.syncPendingRecovery());
    this.database.registerSweep("sync unsaved recovery", () => {
      this.database.tryRecoverWrites();
    });
    this.diskFiles = options.diskFiles ?? nodeDiskFiles;
    this.moveToTrash = options.moveToTrash;
    const watcher =
      options.enableDiskWatcher === false || options.watchFile
        ? undefined
        : new DiskWatcher({ debounceMs: options.watcherDebounceMs });
    this.watchesDisk = watcher !== undefined;
    this.watchFile =
      options.watchFile ??
      (watcher ? (filePath, onChange) => watcher.watchFile(filePath, onChange) : undefined);
    this.onClose(() => this.database.close());
    this.onClose(() => {
      for (const uri of this.watchCleanups.keys()) {
        this.stopWatchingFile(uri);
      }
      watcher?.close();
    });
    const workScope = Scope.forkUnsafe(this.scope, "parallel");
    this.work = new BackgroundWork(workScope);
    this.loadsInProgress = Effect.runSync(
      FiberMap.make<DocumentUri, LoadedFile, AuthorityError>().pipe(Scope.provide(workScope)),
    );
    this.folders = new Folders({
      store: new FolderStore(this.database),
      work: this.work,
      emit: (event) => this.emit(event),
      onOpened: (folderId) => this.desk.folderOpened(folderId),
      watches: options.enableDiskWatcher !== false,
      watcherDebounceMs: options.watcherDebounceMs,
    });
    this.onClose(() => this.folders.close());
    this.restoreDirtyUntitledBuffers();
    this.desk = new Desk({
      store: new DeskStore(this.database),
      emit: (event) => this.emit(event),
      openForAgent: async (actorId, filePath) =>
        (await this.openFileAs(actorId, filePath, { activate: false })).uri,
      getText: (uri) => this.buffers.get(uri)?.text,
      listFolders: () => this.folders.all,
      sendToChat: (chat, message) => this.work.run(sendToChat(chat, message)),
      readChatDetails: (chat) => this.work.run(readChatDetails(chat)),
    });
    this.onClose(() => this.desk.close());
  }

  subscribe(listener: (event: AuthorityEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  createFile(folderPath: string, name: string, actorId: ActorId): Promise<OpenFileResult> {
    return this.work
      .run(createFileOnDisk(folderPath, name))
      .then(({ path: filePath }) => this.openFileAs(actorId, filePath));
  }

  async createFolder(folderPath: string, name: string): Promise<EntryOnDisk> {
    const created = await this.work.run(createFolderOnDisk(folderPath, name));
    if (this.window.isAttached) {
      const place = { uri: created.uri, kind: "open_folder" as const };
      this.window.showInFileList(place).catch(() => undefined);
    }
    return created;
  }

  renameEntry(entryPath: string, name: string): Promise<EntryOnDisk> {
    return this.work.run(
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
    return this.work.run(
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
    const folderId = this.desk.currentArrangement?.folderId;
    const rootUri = folderId ? this.folders.at(folderId)?.rootUri : undefined;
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
    this.database.deferRecoverySync(() => {
      const openAffected = this.openUrisAt(move.from);
      const openSet = new Set(openAffected);
      const closedAffected = this.store
        .listUnsavedWork()
        .map(({ uri }) => uri)
        .filter((uri) => !openSet.has(uri) && uriAfterMove(uri, move) !== uri);
      let movePersisted = true;
      try {
        this.store.moveRecoveryBuffers(move);
      } catch {
        movePersisted = false;
      }
      this.followMovedClosedRecovery(move);
      this.followPendingMove(move, openSet);
      if (!movePersisted) {
        this.recordFailedMove(move, openAffected, closedAffected);
      }
      for (const uri of openAffected) {
        this.moveBuffer(uri, uriAfterMove(uri, move));
      }
      this.activeUri = this.activeUri && uriAfterMove(this.activeUri, move);
      this.window.viewport = this.window.viewport && {
        ...this.window.viewport,
        uri: uriAfterMove(this.window.viewport.uri, move),
      };
      this.folders.entryMoved(move);
      this.emit({ kind: "entry_moved", move });
      this.desk.entryMoved(move);
    });
  }

  private followMovedClosedRecovery(move: FileMove): void {
    for (const [uri, record] of Array.from(this.movedClosedRecovery)) {
      const movedUri = uriAfterMove(uri, move);
      if (movedUri !== uri) {
        this.movedClosedRecovery.delete(uri);
        this.movedClosedRecovery.set(movedUri, { ...record, uri: movedUri });
        this.pendingRecoverySync.delete(uri);
        this.pendingRecoverySync.add(movedUri);
      }
    }
  }

  private recordFailedMove(
    move: FileMove,
    openAffected: readonly DocumentUri[],
    closedAffected: readonly DocumentUri[],
  ): void {
    for (const uri of openAffected) {
      this.store.markStaleDeleted(uri);
      this.pendingRecoverySync.add(uri);
      this.pendingRecoverySync.add(uriAfterMove(uri, move));
    }
    for (const uri of closedAffected) {
      const snapshot = this.store.getRecoveryBuffer(uri);
      const movedUri = uriAfterMove(uri, move);
      if (snapshot) {
        this.movedClosedRecovery.set(movedUri, { ...snapshot, uri: movedUri });
        this.store.markStaleDeleted(uri);
        this.pendingRecoverySync.add(uri);
        this.pendingRecoverySync.add(movedUri);
      }
    }
  }

  private followPendingMove(move: FileMove, openAffected: ReadonlySet<DocumentUri>): void {
    for (const uri of openAffected) {
      if (this.pendingRecoverySync.delete(uri)) {
        this.pendingRecoverySync.add(uriAfterMove(uri, move));
      }
    }
    for (const [uri, sinceMs] of Array.from(this.dirtySinceMs)) {
      const movedUri = uriAfterMove(uri, move);
      if (movedUri !== uri) {
        this.dirtySinceMs.delete(uri);
        this.dirtySinceMs.set(movedUri, sinceMs);
      }
    }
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

  async showInFileList(targetPath: string, isOpen = true): Promise<void> {
    const place = await this.work.run(
      resolveFileTarget(targetPath).pipe(
        Effect.flatMap((filePath) =>
          Effect.tryPromise({ try: () => fs.stat(filePath), catch: toFileError }).pipe(
            Effect.map((stats) => ({
              uri: filePathToDocumentUri(filePath),
              kind: kindInFileList(stats.isDirectory(), isOpen),
            })),
          ),
        ),
      ),
    );
    await this.window.showInFileList(place);
  }

  searchFolder(
    params: FolderSearchParams,
    options?: FolderSearchOptions,
  ): Promise<FolderSearchResult> {
    return this.work.run(
      searchFolder(
        params,
        () => [...this.buffers.values()].filter((state) => isDirty(state)),
        options,
      ),
    );
  }

  openFile(pathOrUri: string, options?: OpenFileOptions): Promise<OpenFileResult> {
    return this.work.run(
      resolveFileTarget(pathOrUri).pipe(
        Effect.flatMap((filePath) => {
          const uri = canonicalPathToDocumentUri(filePath);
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

    const shouldActivate = options?.activate !== false;
    const includeSnapshot = options?.includeSnapshot === true;
    const eventSnapshot = shouldActivate ? this.activationSnapshotOf(state) : undefined;
    if (shouldActivate) {
      this.activateBuffer(state, options?.line, options?.column, eventSnapshot);
    }
    const returnSnapshot = includeSnapshot
      ? (eventSnapshot ?? this.inlineSnapshotOf(state))
      : undefined;

    return describeOpened(state, {
      selection,
      recoveredFromStore: loaded.recoveredFromStore,
      snapshot: returnSnapshot,
    });
  }

  private activationSnapshotOf(state: DocumentState): BufferSnapshot | undefined {
    return this.subscribers.size > 0 && !isPictureWithoutText(state.uri)
      ? this.inlineSnapshotOf(state)
      : undefined;
  }

  private activateBuffer(
    state: DocumentState,
    line?: number,
    column?: number,
    snapshot = this.activationSnapshotOf(state),
  ): void {
    this.activeUri = state.uri;
    this.emit({
      kind: "active_buffer_changed",
      uri: state.uri,
      line,
      column,
      ...(snapshot === undefined ? {} : { snapshot }),
    });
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
    this.persistBuffer(state);
    this.activateBuffer(state);
    return describeOpened(state);
  }

  closeBuffer(uri: DocumentUri): void {
    const canonicalUri = this.resolveBufferUri(uri);
    this.stopWatchingFile(canonicalUri);
    this.buffers.delete(canonicalUri);
    this.dirtySinceMs.delete(canonicalUri);
    try {
      this.store.deleteRecoveryBuffer(canonicalUri);
    } catch {
      this.pendingRecoverySync.add(canonicalUri);
    }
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
    return this.work.run(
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
    const byUri = new Map<DocumentUri, UnsavedWork>();
    for (const work of this.store.listUnsavedWork()) {
      byUri.set(work.uri, { ...work, isOpen: this.isOpenOrOpening(work.uri) });
    }
    for (const [uri, record] of this.movedClosedRecovery) {
      byUri.set(uri, {
        uri,
        unsavedSinceMs: record.updatedAtMs,
        isOpen: this.isOpenOrOpening(uri),
      });
    }
    for (const state of this.buffers.values()) {
      if (isDirty(state) && !byUri.has(state.uri)) {
        byUri.set(state.uri, {
          uri: state.uri,
          unsavedSinceMs: this.dirtySinceMs.get(state.uri) ?? Date.now(),
          isOpen: true,
        });
      } else if (!isDirty(state) && byUri.has(state.uri)) {
        byUri.delete(state.uri);
      }
    }
    return [...byUri.values()];
  }

  discardUnsavedWork(uri: DocumentUri): void {
    const canonicalUri = this.resolveBufferUri(uri);
    if (this.isOpenOrOpening(canonicalUri)) {
      throw new AuthorityError({
        code: "buffer_still_open",
        message: `Buffer is open, close it to discard its unsaved work: ${uri}`,
      });
    }
    try {
      this.store.deleteRecoveryBuffer(canonicalUri, {
        markStaleOnFailure: false,
      });
      this.movedClosedRecovery.delete(canonicalUri);
      this.pendingRecoverySync.delete(canonicalUri);
    } catch (error) {
      throw toFileError(error);
    }
  }

  private isOpenOrOpening(uri: DocumentUri): boolean {
    return this.buffers.has(uri) || this.loadInProgress(uri) !== undefined;
  }

  getBufferSnapshot(uri: DocumentUri): BufferSnapshot | undefined {
    const state = this.buffers.get(this.resolveBufferUri(uri));
    return state ? this.snapshotOf(state) : undefined;
  }

  private snapshotOf(state: DocumentState): BufferSnapshot {
    return {
      summary: summarizeBuffer(state),
      content: state.text.toString(),
      selection: state.sessions[HUMAN_ACTOR_ID]?.selection ?? createSelection(0, 0),
      diskConflictContent: state.diskConflict?.diskText.toString(),
    };
  }

  private inlineSnapshotOf(state: DocumentState): BufferSnapshot | undefined {
    const conflictLength = state.diskConflict?.diskText.length ?? 0;
    if (state.text.length + conflictLength > MAX_INLINE_SNAPSHOT_CHARS) {
      return undefined;
    }
    return this.snapshotOf(state);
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
    return this.work.run(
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
    return this.work.run(this.inFileTurn(state.uri, this.performReloadFromDisk(state.uri)));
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

  updateViewport(snapshot: ViewportSnapshot): void {
    this.window.attach();
    this.window.viewport = snapshot;
    this.activeUri = snapshot.uri;
  }

  get recoveryStatus(): RecoveryStatus {
    return this.database.status;
  }

  getEditorState(options?: {
    readonly includeActiveSnapshot?: boolean | undefined;
  }): EditorStateSnapshot {
    const activeBuffer =
      options?.includeActiveSnapshot && this.activeUri !== undefined
        ? this.buffers.get(this.activeUri)
        : undefined;
    const activeSnapshot =
      activeBuffer && !isPictureWithoutText(activeBuffer.uri)
        ? this.inlineSnapshotOf(activeBuffer)
        : undefined;
    return {
      folders: this.folders.all,
      buffers: [...this.buffers.values()].map(summarizeBuffer),
      activeUri: this.activeUri,
      ...(activeSnapshot === undefined ? {} : { activeSnapshot }),
      windowAttached: this.window.isAttached,
      viewport: this.window.viewport,
      arrangement: this.desk.currentArrangement,
      recovery: this.database.status,
    };
  }

  syncFileFromDisk(uri: DocumentUri): Promise<void> {
    const canonicalUri = this.resolveBufferUri(uri);
    return this.work.run(this.inFileTurn(canonicalUri, this.performDiskSync(canonicalUri)));
  }

  close(): Promise<void> {
    return Effect.runPromise(Scope.close(this.scope, Exit.void));
  }

  private onClose(release: () => void): void {
    Effect.runSync(Scope.addFinalizer(this.scope, Effect.sync(release)));
  }

  private inFileTurn<Result>(
    uri: DocumentUri,
    operation: Effect.Effect<Result, AuthorityError>,
  ): Effect.Effect<Result, AuthorityError> {
    const turn = this.fileTurns.get(uri) ?? Semaphore.makeUnsafe(1);
    this.fileTurns.set(uri, turn);
    return Semaphore.withPermit(turn, operation);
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
      this.dirtySinceMs.set(record.uri, record.updatedAtMs);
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
    const movedRecovery = this.movedClosedRecovery.get(uri);
    return this.waitUntilWatchingCannotBlock(filePath).pipe(
      Effect.andThen(
        Effect.try({
          try: () => this.startWatchingFile(uri, filePath),
          catch: toFileError,
        }),
      ),
      Effect.andThen(
        loadInitialFileState(this.store, this.diskFiles, uri, filePath, movedRecovery),
      ),
      Effect.tap((loaded) =>
        Effect.sync(() => {
          this.movedUris.delete(uri);
          this.movedClosedRecovery.delete(uri);
          this.buffers.set(uri, loaded.state);
          this.trackDirtyTimestamp(loaded.state);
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
    this.trackDirtyTimestamp(state);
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
    this.trackDirtyTimestamp(state);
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
    this.trackDirtyTimestamp(next);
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
    this.trackDirtyTimestamp(state);
    persistDocumentRecovery(this.store, state);
  }

  private trackDirtyTimestamp(state: DocumentState): void {
    if (isDirty(state)) {
      if (!this.dirtySinceMs.has(state.uri)) {
        this.dirtySinceMs.set(state.uri, Date.now());
      }
    } else {
      this.dirtySinceMs.delete(state.uri);
    }
  }

  private syncPendingRecovery(): boolean {
    try {
      this.store.flushPendingEdits();
    } catch {
      return false;
    }
    for (const uri of Array.from(this.pendingRecoverySync)) {
      const state = this.buffers.get(uri);
      const movedClosed = this.movedClosedRecovery.get(uri);
      if (state) {
        if (!persistDocumentRecovery(this.store, state)) {
          return false;
        }
      } else if (movedClosed) {
        try {
          this.store.saveRecoveryBuffer(movedClosed);
          this.movedClosedRecovery.delete(uri);
        } catch {
          return false;
        }
      } else {
        try {
          this.store.deleteRecoveryBuffer(uri);
        } catch {
          return false;
        }
      }
    }
    return this.pendingRecoverySync.size === 0 && this.desk.flushUnsaved();
  }

  private waitUntilWatchingCannotBlock(filePath: string): Effect.Effect<void> {
    return this.watchesDisk
      ? Effect.promise(() =>
          waitForMacFolderPermission(path.dirname(filePath)).catch(() => undefined),
        )
      : Effect.void;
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
