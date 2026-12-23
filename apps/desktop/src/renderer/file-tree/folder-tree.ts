import type { PersistedFolderRecord } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import type { DesktopBridge } from "../../ipc.contract.ts";
import { isInFolder, pathInFolder } from "../files/file-names.ts";
import { createDirectoryBridge } from "./directory-bridge.ts";
import { ExpandedFolders } from "./expanded-folders.ts";
import { FileTreeModel } from "./file-tree-model.ts";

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

  async rowOf(
    uri: DocumentUri,
    { opensFolder = false }: { readonly opensFolder?: boolean } = {},
  ): Promise<number | undefined> {
    const { folder } = this;
    if (!folder || !isInFolder(uri, folder.rootUri)) {
      return undefined;
    }
    await this.opened;
    if (this.folder !== folder) {
      return undefined;
    }
    const names = pathInFolder(uri, folder.rootUri).split("/");
    return opensFolder ? this.model.openFolderAt(names) : this.model.openFoldersAbove(names);
  }

  directoryChanged(directoryPath: string): void {
    this.model.handleDirectoryChanged(directoryPath);
  }

  refresh(): void {
    void this.model.refreshExpanded();
  }

  saveNow(): void {
    this.expandedFolders.saveNow();
  }
}
