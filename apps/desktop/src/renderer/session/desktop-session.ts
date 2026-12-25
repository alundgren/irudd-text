import { uriAfterMove, type DocumentUri, type FileMove } from "@irudd-text/core";
import type { AuthorityEvent } from "@irudd-text/authority";
import type { DesktopBridge } from "../../ipc.contract.ts";
import {
  OpenFile,
  type FileEvent,
  type FileStatus,
  type JumpTarget,
  type MountSurfaceOptions,
  type MountedEditorSurface,
} from "./open-file.ts";

export interface DesktopSessionOptions {
  readonly bridge: DesktopBridge;
  readonly mountSurface: (options: MountSurfaceOptions) => MountedEditorSurface;
  readonly onAuthorityLost?: (() => void) | undefined;
  readonly onFileStatusChange?: ((status: FileStatus) => void) | undefined;
  readonly onFileProblem?: ((problem: string) => void) | undefined;
  readonly onShowAsked?: ((uri: DocumentUri, target: JumpTarget) => void) | undefined;
  readonly onFileShown?: ((uri: DocumentUri, target: JumpTarget | undefined) => void) | undefined;
  readonly onFileSaved?: ((uri: DocumentUri, isDirty: boolean) => void) | undefined;
  readonly onFileClosed?: ((uri: DocumentUri) => void) | undefined;
  readonly canFocusText?: ((uri: DocumentUri) => boolean) | undefined;
  readonly onOtherEvent?: ((event: AuthorityEvent) => void) | undefined;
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
  private isAuthorityLost = false;
  private showSequence = 0;
  private filesOpened = 0;

  constructor(options: DesktopSessionOptions) {
    this.options = options;
    this.bridge = options.bridge;
    this.unsubscribers.push(
      this.bridge.onAuthorityEvent((event) => this.handleAuthorityEvent(event)),
      this.bridge.onAuthorityLost(() => this.handleAuthorityLost()),
    );
  }

  get activeFile(): OpenFile | undefined {
    return this.activeUri === undefined ? undefined : this.files.get(this.activeUri);
  }

  fileAt(uri: DocumentUri): OpenFile | undefined {
    return this.files.get(uri);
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

  async undo(): Promise<void> {
    await this.activeFile?.runHistoryAction("undo");
  }

  async redo(): Promise<void> {
    await this.activeFile?.runHistoryAction("redo");
  }

  selectAll(): void {
    this.activeFile?.selectAll();
  }

  makeActive(uri: DocumentUri | undefined): void {
    if (this.activeUri === uri) {
      return;
    }
    this.showSequence++;
    const file = uri === undefined ? undefined : this.files.get(uri);
    this.moveActiveTo(file?.uri);
    file?.surface.reportViewport();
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
    }
  }

  private forgetLoading(uri: DocumentUri): void {
    const entry = this.loading.get(uri);
    if (entry) {
      entry.isForgotten = true;
      this.loading.delete(uri);
    }
  }

  async mountBuffer(uri: DocumentUri, jumpTarget?: JumpTarget): Promise<void> {
    if (this.isAuthorityLost) {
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
    if (this.options.canFocusText?.(file.uri) ?? true) {
      file.surface.focus();
    }
    file.surface.reportViewport();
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
        onStatusChange: (status) => this.options.onFileStatusChange?.(status),
        onProblem: (problem) => this.options.onFileProblem?.(problem),
        isActive: (uri) => this.activeUri === uri,
      });
      this.files.set(entry.uri, file);
      if (this.isAuthorityLost) {
        file.loseAuthority();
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

  private handleAuthorityLost(): void {
    this.isAuthorityLost = true;
    for (const file of this.files.values()) {
      file.loseAuthority();
    }
    this.options.onAuthorityLost?.();
  }

  private handleAuthorityEvent(event: AuthorityEvent): void {
    if (event.kind === "active_buffer_changed") {
      const target = { line: event.line, column: event.column };
      if (this.options.onShowAsked) {
        this.options.onShowAsked(event.uri, target);
      } else {
        void this.mountBuffer(event.uri, target);
      }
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
    if (event.kind === "buffer_saved") {
      this.options.onFileSaved?.(event.uri, event.dirty);
    }
  }
}
