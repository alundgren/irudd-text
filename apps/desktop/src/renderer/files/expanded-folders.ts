import type { PersistedFolderRecord } from "@irudd-text/authority";
import type { DesktopBridge } from "../../ipc.contract.ts";
import type { FileTreeModel } from "./file-tree-model.ts";

const SAVE_DELAY_MS = 250;

type ExpandedPathCalls = Pick<DesktopBridge, "getExpandedPaths" | "saveExpandedPaths">;

export class ExpandedFolders {
  private readonly calls: ExpandedPathCalls;
  private readonly model: FileTreeModel;
  private folder: PersistedFolderRecord | undefined;
  private restoring = false;
  private hasUnsavedChange = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(calls: ExpandedPathCalls, model: FileTreeModel) {
    this.calls = calls;
    this.model = model;
  }

  async openFolder(folder: PersistedFolderRecord | undefined): Promise<void> {
    if (folder?.folderId === this.folder?.folderId) {
      return;
    }
    void this.saveNow();
    this.hasUnsavedChange = false;
    this.folder = folder;
    this.restoring = folder !== undefined;
    await this.model.setRoot(folder?.rootPath, {
      expandedPaths: folder && this.calls.getExpandedPaths({ folderId: folder.folderId }),
    });
    if (this.folder !== folder) {
      return;
    }
    this.restoring = false;
    if (this.hasUnsavedChange) {
      this.saveSoon();
    }
  }

  saveSoon(): void {
    this.hasUnsavedChange = true;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.saveNow(), SAVE_DELAY_MS);
  }

  async saveNow(): Promise<void> {
    clearTimeout(this.saveTimer);
    if (!this.folder || !this.hasUnsavedChange || this.restoring) {
      return;
    }
    this.hasUnsavedChange = false;
    await this.calls
      .saveExpandedPaths({
        folderId: this.folder.folderId,
        expandedPaths: this.model.getExpandedPaths(),
      })
      .catch(() => undefined);
  }
}
