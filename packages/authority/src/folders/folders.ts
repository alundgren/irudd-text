import crypto from "node:crypto";
import path from "node:path";
import * as Effect from "effect/Effect";
import { uriAfterMove, type DocumentUri, type FileMove } from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import type { AuthorityEvent } from "../authority/authority-types.ts";
import type { BackgroundWork } from "../authority/background-work.ts";
import {
  DirectoryReader,
  inspectFolder,
  type InspectedFolder,
  type ReadDirectoryOptions,
  type ReadDirectoryResult,
} from "../fs/directory-reader.ts";
import { DirectoryWatcher } from "../fs/directory-watcher.ts";
import { macFolderPermission } from "../fs/folder-permission.ts";
import { folderAround } from "../fs/folder-around.ts";
import { listFolderFiles } from "../fs/folder-files.ts";
import { canonicalizeFilePath, comparablePath, documentUriToFilePath } from "../fs/uri.ts";
import type { FolderFiles, PersistedFolderRecord } from "../ipc/authority-api.ts";
import type { FolderStore } from "../persistence/folder-store.ts";

export interface FoldersOptions {
  readonly store: FolderStore;
  readonly work: BackgroundWork;
  readonly emit: (event: AuthorityEvent) => void;
  readonly onOpened: (folderId: string) => void;
  readonly watches: boolean;
  readonly watcherDebounceMs: number | undefined;
}

function directoryKey(directoryPath: string): string {
  return comparablePath(canonicalizeFilePath(directoryPath));
}

export class Folders {
  private readonly options: FoldersOptions;
  private readonly known = new Map<string, PersistedFolderRecord>();
  private readonly reader = new DirectoryReader();
  private readonly watcher: DirectoryWatcher | undefined;
  private readonly watches = new Map<string, () => void>();

  constructor(options: FoldersOptions) {
    this.options = options;
    this.watcher = options.watches
      ? new DirectoryWatcher({ debounceMs: options.watcherDebounceMs })
      : undefined;
    for (const folder of options.store.listFolders()) {
      this.known.set(folder.folderId, folder);
    }
  }

  get all(): readonly PersistedFolderRecord[] {
    return [...this.known.values()];
  }

  at(folderId: string): PersistedFolderRecord | undefined {
    return this.known.get(folderId);
  }

  entryMoved(move: FileMove): void {
    for (const folder of this.known.values()) {
      this.moveKnownFolder(folder, uriAfterMove(folder.rootUri, move));
    }
  }

  close(): void {
    for (const stop of this.watches.values()) {
      stop();
    }
    this.watches.clear();
    this.watcher?.close();
    this.reader.close();
  }

  open(folderPath: string): Promise<PersistedFolderRecord> {
    return this.options.work.run(
      inspectFolder(folderPath).pipe(Effect.map((inspected) => this.rememberFolder(inspected))),
    );
  }

  private rememberFolder(inspected: InspectedFolder): PersistedFolderRecord {
    const existing =
      this.options.store.getFolderByRootUri(inspected.rootUri) ??
      [...this.known.values()].find((folder) => folder.rootUri === inspected.rootUri);
    const record: PersistedFolderRecord = {
      folderId: existing?.folderId ?? crypto.randomUUID(),
      rootUri: inspected.rootUri,
      rootPath: inspected.rootPath,
      openedAtMs: Date.now(),
    };
    this.options.store.upsertFolder(record);
    this.known.set(record.folderId, record);
    this.options.onOpened(record.folderId);
    this.options.emit({ kind: "folder_opened", folder: record });
    return record;
  }

  async folderAround(uri: DocumentUri): Promise<{ readonly path: string }> {
    const filePath = documentUriToFilePath(uri);
    if (filePath === undefined) {
      throw new AuthorityError({
        code: "invalid_target",
        message: `Not a file on disk: ${uri}`,
      });
    }
    return { path: await folderAround(filePath) };
  }

  getExpandedPaths(folderId: string): readonly string[] {
    this.requireFolder(folderId);
    return this.options.store.readExpandedPaths(folderId);
  }

  saveExpandedPaths(folderId: string, expandedPaths: readonly string[]): void {
    this.requireFolder(folderId);
    this.options.store.saveExpandedPaths(folderId, expandedPaths);
  }

  private requireFolder(folderId: string): void {
    if (!this.known.has(folderId)) {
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
    return this.options.work.runCancellable(this.reader.readPage(directoryPath, options), signal);
  }

  listFolderFiles(folderPath: string, limit?: number): Promise<FolderFiles> {
    return this.options.work.run(listFolderFiles(folderPath, limit));
  }

  watchDirectory(directoryPath: string, rootPath?: string): Promise<{ readonly path: string }> {
    return this.options.work.run(
      inspectFolder(directoryPath).pipe(
        Effect.tap(({ rootPath: folderPath }) =>
          this.watcher ? macFolderPermission(folderPath) : Effect.void,
        ),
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
    const stop = this.watches.get(key);
    if (stop) {
      stop();
      this.watches.delete(key);
    }
  }

  private moveKnownFolder(folder: PersistedFolderRecord, rootUri: DocumentUri): void {
    const rootPath = documentUriToFilePath(rootUri);
    if (rootUri !== folder.rootUri && rootPath) {
      const moved = { ...folder, rootUri, rootPath };
      this.known.set(folder.folderId, moved);
      this.options.store.moveFolder(moved);
    }
  }

  private startWatchingDirectory(inspected: InspectedFolder, rootPath?: string): void {
    if (!this.watcher) {
      return;
    }
    const key = comparablePath(inspected.rootPath);
    if (this.watches.has(key)) {
      return;
    }
    const watchRoot = this.resolveWatchRoot(key, rootPath);
    const stop = this.watcher.watchDirectory(
      inspected.rootPath,
      () => {
        this.options.emit({
          kind: "directory_changed",
          path: inspected.rootPath,
          uri: inspected.rootUri,
        });
      },
      watchRoot,
    );
    this.watches.set(key, stop);
  }

  private resolveWatchRoot(targetKey: string, explicitRoot?: string): string | undefined {
    if (explicitRoot !== undefined && path.isAbsolute(explicitRoot)) {
      const explicitKey = comparablePath(explicitRoot);
      for (const folder of this.known.values()) {
        if (comparablePath(folder.rootPath) === explicitKey) {
          return folder.rootPath;
        }
      }
      return canonicalizeFilePath(explicitRoot);
    }
    let bestMatch: string | undefined;
    for (const folder of this.known.values()) {
      const folderKey = comparablePath(folder.rootPath);
      const prefix = folderKey.endsWith(path.sep) ? folderKey : `${folderKey}${path.sep}`;
      if (targetKey === folderKey || targetKey.startsWith(prefix)) {
        if (bestMatch === undefined || folder.rootPath.length > bestMatch.length) {
          bestMatch = folder.rootPath;
        }
      }
    }
    return bestMatch;
  }
}
