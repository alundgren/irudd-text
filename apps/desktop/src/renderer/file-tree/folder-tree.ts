import type { PersistedFolderRecord } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import type { DesktopBridge } from "../../ipc.contract.ts";
import { pathInFolder } from "../files/file-names.ts";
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

  async openFoldersAbove(uri: DocumentUri): Promise<number | undefined> {
    const { folder } = this;
    if (!folder || !uri.startsWith(`${folder.rootUri.replace(/\/$/, "")}/`)) {
      return undefined;
    }
    await this.opened;
    return this.folder === folder
      ? this.model.openFoldersAbove(pathInFolder(uri, folder.rootUri).split("/"))
      : undefined;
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
