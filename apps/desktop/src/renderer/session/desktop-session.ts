import { uriAfterMove, type DocumentUri, type FileMove } from "@irudd-text/core";
import type { AuthorityEvent } from "@irudd-text/authority";
import type { DesktopBridge, MenuAction } from "../../ipc.contract.ts";
import {
  OpenFile,
  formatError,
  type FileEvent,
  type FileStatus,
  type JumpTarget,
  type MountSurfaceOptions,
  type MountedEditorSurface,
} from "./open-file.ts";

export interface DesktopSessionStatus {
  readonly uri: DocumentUri | undefined;
  readonly dirty: boolean;
  readonly hasDiskConflict: boolean;
  readonly authorityDisconnected: boolean;
  readonly message: string;
}

export interface DesktopSessionOptions {
  readonly bridge: DesktopBridge;
  readonly mountSurface: (options: MountSurfaceOptions) => MountedEditorSurface;
  readonly onStatusChange: (status: DesktopSessionStatus) => void;
  readonly onFileStatusChange?: ((status: FileStatus) => void) | undefined;
  readonly onFileShown?: ((uri: DocumentUri, target: JumpTarget | undefined) => void) | undefined;
  readonly onFileClosed?: ((uri: DocumentUri) => void) | undefined;
  readonly onOtherEvent?: ((event: AuthorityEvent) => void) | undefined;
  readonly takeMenuAction?: ((action: MenuAction) => void) | undefined;
}

interface FileBeingLoaded {
  uri: DocumentUri;
  loaded: Promise<OpenFile | undefined>;
  readonly eventsMeanwhile: FileEvent[];
  isForgotten: boolean;
}

export class DesktopSession {
  private readonly options: DesktopSessionOptions;
  private readonly bridge: DesktopBridge;
  private readonly sessionPrefix = `win-${Math.random().toString(36).slice(2, 10)}`;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly files = new Map<DocumentUri, OpenFile>();
  private readonly loading = new Map<DocumentUri, FileBeingLoaded>();
  private activeUri: DocumentUri | undefined;
  private authorityLostReason: string | undefined;
  private message = "";
  private showSequence = 0;
  private filesOpened = 0;
  private latestShow: Promise<void> = Promise.resolve();

  constructor(options: DesktopSessionOptions) {
    this.options = options;
    this.bridge = options.bridge;
    this.unsubscribers.push(
      this.bridge.onAuthorityEvent((event) => this.handleAuthorityEvent(event)),
      this.bridge.onAuthorityLost((reason) => this.handleAuthorityLost(reason)),
      this.bridge.onMenuAction((action) => {
        if (options.takeMenuAction) {
          options.takeMenuAction(action);
        } else {
          this.runMenuAction(action);
        }
      }),
    );
  }

  get activeFile(): OpenFile | undefined {
    return this.activeUri === undefined ? undefined : this.files.get(this.activeUri);
  }

  fileAt(uri: DocumentUri): OpenFile | undefined {
    return this.files.get(uri);
  }

  async init(fallbackUri?: DocumentUri): Promise<void> {
    const showsBeforeInit = this.showSequence;
    const state = await this.bridge.getEditorState({});
    const uri = state.activeUri ?? fallbackUri ?? state.buffers[0]?.uri;
    if (this.showSequence === showsBeforeInit && uri) {
      await this.mountBuffer(uri);
      return;
    }
    await this.latestShow;
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribers.splice(0)) {
      unsubscribe();
    }
    for (const uri of this.loading.keys()) {
      this.forgetLoading(uri);
    }
    for (const file of this.files.values()) {
      file.destroy();
    }
    this.files.clear();
  }

  async openFileDialog(): Promise<void> {
    await this.askAuthority(() => this.bridge.openFileDialog());
  }

  async createUntitled(): Promise<void> {
    await this.askAuthority(() => this.bridge.createUntitled({}));
  }

  async save(): Promise<void> {
    await this.activeFile?.save();
  }

  async undo(): Promise<void> {
    await this.activeFile?.runHistoryAction("undo");
  }

  async redo(): Promise<void> {
    await this.activeFile?.runHistoryAction("redo");
  }

  async resolveDiskConflict(resolution: "keep_buffer" | "reload_disk"): Promise<void> {
    await this.activeFile?.resolveDiskConflict(resolution);
  }

  selectAll(): void {
    this.activeFile?.selectAll();
  }

  mountBuffer(uri: DocumentUri, jumpTarget?: JumpTarget): Promise<void> {
    this.latestShow = this.showBuffer(uri, jumpTarget);
    return this.latestShow;
  }

  makeActive(uri: DocumentUri | undefined): void {
    if (this.activeUri === uri) {
      return;
    }
    this.showSequence++;
    const file = uri === undefined ? undefined : this.files.get(uri);
    this.moveActiveTo(file?.uri);
    file?.surface.reportViewport();
    this.reportStatus(file?.status.message ?? "");
  }

  load(uri: DocumentUri): Promise<OpenFile | undefined> {
    const known = this.files.get(uri);
    if (known) {
      return Promise.resolve(known);
    }
    const alreadyLoading = this.loading.get(uri);
    if (alreadyLoading) {
      return alreadyLoading.loaded;
    }
    const entry: FileBeingLoaded = {
      uri,
      eventsMeanwhile: [],
      isForgotten: false,
      loaded: Promise.resolve(undefined),
    };
    this.loading.set(uri, entry);
    entry.loaded = this.fetchFile(entry);
    return entry.loaded;
  }

  forget(uri: DocumentUri): void {
    this.forgetLoading(uri);
    const file = this.files.get(uri);
    if (!file) {
      return;
    }
    this.files.delete(uri);
    file.destroy();
    if (this.activeUri === uri) {
      this.activeUri = undefined;
      this.reportStatus("");
    }
  }

  private forgetLoading(uri: DocumentUri): void {
    const entry = this.loading.get(uri);
    if (entry) {
      entry.isForgotten = true;
      this.loading.delete(uri);
    }
  }

  runMenuAction(action: MenuAction): void {
    switch (action) {
      case "open":
        void this.openFileDialog();
        return;
      case "new":
        void this.createUntitled();
        return;
      case "save":
        void this.save();
        return;
      case "undo":
        void this.undo();
        return;
      case "redo":
        void this.redo();
        return;
      case "selectAll":
        this.selectAll();
        return;
      default:
    }
  }

  private async showBuffer(uri: DocumentUri, jumpTarget?: JumpTarget): Promise<void> {
    if (this.authorityLostReason !== undefined) {
      return;
    }
    const token = ++this.showSequence;
    const file = await this.load(uri);
    if (!file || token !== this.showSequence) {
      return;
    }
    this.moveActiveTo(file.uri);
    this.options.onFileShown?.(file.uri, jumpTarget);
    file.jumpTo(jumpTarget ?? {});
    file.surface.focus();
    file.surface.reportViewport();
    this.reportStatus(file.status.message);
  }

  private moveActiveTo(uri: DocumentUri | undefined): void {
    const left = this.activeFile;
    this.activeUri = uri;
    if (left && left.uri !== uri && left.controller.isComposing) {
      left.controller.endComposition();
    }
  }

  private async fetchFile(entry: FileBeingLoaded): Promise<OpenFile | undefined> {
    try {
      const snapshot = await this.bridge.getBufferSnapshot({ uri: entry.uri });
      if (!snapshot || entry.isForgotten) {
        return undefined;
      }
      const file = new OpenFile({
        bridge: this.bridge,
        uri: entry.uri,
        snapshot,
        sessionPrefix: `${this.sessionPrefix}-${++this.filesOpened}`,
        mountSurface: this.options.mountSurface,
        onStatusChange: (status) => this.handleFileStatus(status),
        isActive: (uri) => this.activeUri === uri,
      });
      this.files.set(entry.uri, file);
      if (this.authorityLostReason !== undefined) {
        file.loseAuthority(this.authorityLostReason);
      }
      for (const event of entry.eventsMeanwhile) {
        file.handleEvent(event);
      }
      return file;
    } finally {
      if (this.loading.get(entry.uri) === entry) {
        this.loading.delete(entry.uri);
      }
    }
  }

  private followMove(move: FileMove): void {
    for (const [uri, file] of this.files) {
      const movedUri = uriAfterMove(uri, move);
      if (movedUri !== uri) {
        this.files.delete(uri);
        this.files.set(movedUri, file);
        file.moveTo(movedUri);
      }
    }
    for (const [uri, entry] of this.loading) {
      const movedUri = uriAfterMove(uri, move);
      if (movedUri !== uri) {
        this.loading.delete(uri);
        this.loading.set(movedUri, entry);
        entry.uri = movedUri;
      }
    }
    this.activeUri = this.activeUri && uriAfterMove(this.activeUri, move);
  }

  private async askAuthority(ask: () => Promise<unknown>): Promise<void> {
    if (this.authorityLostReason !== undefined) {
      return;
    }
    try {
      await ask();
    } catch (error) {
      this.reportStatus(formatError(error));
    }
  }

  private reportStatus(message: string): void {
    this.message = message;
    const status = this.activeFile?.status;
    this.options.onStatusChange({
      uri: this.activeUri,
      dirty: status?.dirty ?? false,
      hasDiskConflict: status?.hasDiskConflict ?? false,
      authorityDisconnected: this.authorityLostReason !== undefined,
      message: this.message,
    });
  }

  private handleFileStatus(status: FileStatus): void {
    this.options.onFileStatusChange?.(status);
    if (status.uri === this.activeUri) {
      this.reportStatus(status.message);
    }
  }

  private handleAuthorityLost(reason: string): void {
    this.authorityLostReason = reason;
    for (const file of this.files.values()) {
      file.loseAuthority(reason);
    }
    this.reportStatus(reason);
  }

  private handleAuthorityEvent(event: AuthorityEvent): void {
    if (event.kind === "active_buffer_changed") {
      void this.mountBuffer(event.uri, { line: event.line, column: event.column });
      return;
    }
    if (event.kind === "buffer_closed") {
      this.forget(event.uri);
      this.options.onFileClosed?.(event.uri);
      return;
    }
    if (event.kind === "entry_moved") {
      this.followMove(event.move);
    }
    if (!("uri" in event) || event.kind === "directory_changed") {
      this.options.onOtherEvent?.(event);
      return;
    }
    this.loading.get(event.uri)?.eventsMeanwhile.push(event);
    this.files.get(event.uri)?.handleEvent(event);
  }
}
