import type { PersistedFolderRecord, PlaceInFileList } from "@irudd-text/authority";
import { isInFolder, uriAfterMove, type DocumentUri, type FileMove } from "@irudd-text/core";
import type { DesktopBridge } from "../../ipc.contract.ts";
import { pathInFolder } from "../shared/file-names.ts";
import { createDirectoryBridge } from "./directory-bridge.ts";
import { ExpandedFolders } from "./expanded-folders.ts";
import { FileTreeModel } from "./file-tree-model.ts";

function namesBelow(uri: DocumentUri, rootUri: DocumentUri): readonly string[] {
  return pathInFolder(uri, rootUri).split("/");
}

export class FolderTree {
  readonly model: FileTreeModel;
  private readonly expandedFolders: ExpandedFolders;
  private readonly listeners = new Set<() => void>();
  private folder: PersistedFolderRecord | undefined;
  private opened: Promise<void> = Promise.resolve();

  constructor(bridge: DesktopBridge) {
    this.model = new FileTreeModel(
      createDirectoryBridge(bridge),
      () => {
        for (const listener of this.listeners) {
          listener();
        }
      },
      () => this.expandedFolders.saveSoon(),
    );
    this.expandedFolders = new ExpandedFolders(bridge, this.model);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  openFolder(folder: PersistedFolderRecord | undefined): void {
    this.folder = folder;
    this.opened = this.expandedFolders.openFolder(folder).catch(() => undefined);
  }

  async rowOf(uri: DocumentUri): Promise<number | undefined> {
    const names = await this.namesOf(uri);
    return names?.length === 0 ? 0 : names && this.model.openFoldersAbove(names);
  }

  async arrangeFor({ uri, kind }: PlaceInFileList): Promise<boolean> {
    const names = await this.namesOf(uri);
    if (!names || names.length === 0) {
      return names !== undefined;
    }
    if (kind === "open_folder") {
      return (await this.model.openFolderAt(names)) !== undefined;
    }
    const rowIndex = await this.model.openFoldersAbove(names);
    if (kind === "closed_folder") {
      this.model.closeFolderAt(names);
    }
    return rowIndex !== undefined;
  }

  private async namesOf(uri: DocumentUri): Promise<readonly string[] | undefined> {
    const { folder } = this;
    if (!folder || (uri !== folder.rootUri && !isInFolder(uri, folder.rootUri))) {
      return undefined;
    }
    await this.opened;
    if (this.folder !== folder) {
      return undefined;
    }
    return uri === folder.rootUri ? [] : namesBelow(uri, folder.rootUri);
  }

  directoryChanged(directoryPath: string): void {
    this.model.handleDirectoryChanged(directoryPath);
  }

  entryMoved(move: FileMove): void {
    const rootUri = this.folder?.rootUri;
    if (rootUri !== undefined && isInFolder(move.from, rootUri)) {
      const names = namesBelow(move.from, rootUri);
      const movedNames = namesBelow(uriAfterMove(move.from, move), rootUri);
      void this.model.followRename(names, movedNames.at(-1)!);
    }
  }

  refresh(): void {
    void this.model.refreshExpanded();
  }

  saveNow(): Promise<void> {
    return this.expandedFolders.saveNow();
  }
}
