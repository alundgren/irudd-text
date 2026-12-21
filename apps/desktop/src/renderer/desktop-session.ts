import {
  HUMAN_ACTOR_ID,
  type DocumentUri,
  type SelectionRange,
  type ViewportSnapshot,
} from "@irudd-text/core";
import type { AuthorityEvent, BufferSnapshot } from "@irudd-text/authority";
import { EditorController, type IncomingCommit } from "@irudd-text/editor-view";
import type { DesktopBridge, MenuAction } from "../ipc.contract.ts";

export interface DesktopSessionStatus {
  readonly uri: DocumentUri | undefined;
  readonly dirty: boolean;
  readonly hasDiskConflict: boolean;
  readonly authorityDisconnected: boolean;
  readonly message: string;
}

export interface JumpTarget {
  readonly line?: number | undefined;
  readonly column?: number | undefined;
}

export interface MountedEditorSurface {
  focus(): void;
  receiveCommit(commit: IncomingCommit): void;
  resync(content: string, rev: number, selection?: SelectionRange): void;
  revealSelection(align?: "nearest" | "center"): void;
  refresh(): void;
  destroy(): void;
}

export interface MountSurfaceOptions {
  readonly controller: EditorController;
  readonly onSelectionChange: (selection: SelectionRange) => void;
  readonly onViewportChange: (viewport: ViewportSnapshot) => void;
}

export interface DesktopSessionOptions {
  readonly bridge: DesktopBridge;
  readonly mountSurface: (options: MountSurfaceOptions) => MountedEditorSurface;
  readonly onStatusChange: (status: DesktopSessionStatus) => void;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function applyJumpIfPresent(
  controller: EditorController,
  surface: MountedEditorSurface,
  jumpTarget?: JumpTarget,
): void {
  if (jumpTarget?.line === undefined) {
    surface.revealSelection("nearest");
    return;
  }
  controller.moveToLineColumn(jumpTarget.line, jumpTarget.column ?? 1);
  surface.revealSelection("center");
}

export class DesktopSession {
  private readonly bridge: DesktopBridge;
  private readonly mountSurface: (options: MountSurfaceOptions) => MountedEditorSurface;
  private readonly onStatusChange: (status: DesktopSessionStatus) => void;
  private readonly sessionPrefix = `win-${Math.random().toString(36).slice(2, 10)}`;
  private readonly unsubscribers: Array<() => void> = [];

  private currentUri: DocumentUri | undefined;
  private currentDirty = false;
  private currentConflict = false;
  private authorityDisconnected = false;
  private statusMessage = "";
  private currentSurface: MountedEditorSurface | undefined;
  private currentController: EditorController | undefined;
  private mountSequence = 0;
  private pendingMountUri: DocumentUri | undefined;
  private pendingMountSawChange = false;
  private latestMount: Promise<void> = Promise.resolve();
  private resyncInFlight: Promise<void> | undefined;

  constructor(options: DesktopSessionOptions) {
    this.bridge = options.bridge;
    this.mountSurface = options.mountSurface;
    this.onStatusChange = options.onStatusChange;

    this.unsubscribers.push(
      this.bridge.onAuthorityEvent((event) => {
        this.handleAuthorityEvent(event);
      }),
      this.bridge.onAuthorityLost((reason) => {
        this.authorityDisconnected = true;
        this.currentController?.setReadOnly(true);
        this.emitStatus(reason);
      }),
      this.bridge.onMenuAction((action) => {
        this.runMenuAction(action);
      }),
    );
  }

  async init(): Promise<void> {
    const mountsBeforeInit = this.mountSequence;
    const state = await this.bridge.getEditorState({});
    const initialUri = state.activeUri ?? state.buffers[0]?.uri;
    if (this.mountSequence === mountsBeforeInit && initialUri) {
      await this.mountBuffer(initialUri);
      return;
    }
    if (this.mountSequence === mountsBeforeInit) {
      const created = await this.bridge.createUntitled({});
      if (this.mountSequence === mountsBeforeInit) {
        await this.mountBuffer(created.uri);
        return;
      }
    }
    await this.latestMount;
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribers) {
      unsubscribe();
    }
    this.unsubscribers.length = 0;
    this.currentSurface?.destroy();
    this.currentSurface = undefined;
    this.currentController = undefined;
  }

  async openFileDialog(): Promise<void> {
    if (this.authorityDisconnected) {
      return;
    }
    try {
      await this.bridge.openFileDialog();
    } catch (error) {
      this.emitStatus(formatError(error));
    }
  }

  async createUntitled(): Promise<void> {
    if (this.authorityDisconnected) {
      return;
    }
    try {
      await this.bridge.createUntitled({});
    } catch (error) {
      this.emitStatus(formatError(error));
    }
  }

  async save(): Promise<void> {
    if (!this.currentUri || !this.currentController || this.authorityDisconnected) {
      return;
    }
    const targetUri = this.currentUri;
    await this.currentController.whenSettled();
    if (this.currentUri !== targetUri) {
      return;
    }
    try {
      const result = await this.bridge.saveBuffer({ uri: targetUri });
      if (result.saved) {
        this.emitStatus("Saved");
      } else if (result.conflict) {
        this.emitStatus("Disk conflict");
      } else {
        this.emitStatus(result.error ?? "Save failed");
      }
    } catch (error) {
      this.emitStatus(formatError(error));
    }
  }

  async undo(): Promise<void> {
    await this.runHistoryAction("undo");
  }

  async redo(): Promise<void> {
    await this.runHistoryAction("redo");
  }

  async resolveDiskConflict(resolution: "keep_buffer" | "reload_disk"): Promise<void> {
    if (!this.currentUri || this.authorityDisconnected) {
      return;
    }
    try {
      await this.bridge.resolveDiskConflict({ uri: this.currentUri, resolution });
    } catch (error) {
      this.emitStatus(formatError(error));
    }
  }

  selectAll(): void {
    if (!this.currentController || !this.currentSurface) {
      return;
    }
    this.currentController.selectAll();
    this.currentSurface.refresh();
  }

  mountBuffer(uri: DocumentUri, jumpTarget?: JumpTarget): Promise<void> {
    this.latestMount = this.showBuffer(uri, jumpTarget);
    return this.latestMount;
  }

  private async showBuffer(uri: DocumentUri, jumpTarget?: JumpTarget): Promise<void> {
    if (this.authorityDisconnected) {
      return;
    }
    if (uri === this.currentUri && this.currentController && this.currentSurface) {
      this.mountSequence++;
      this.pendingMountUri = undefined;
      applyJumpIfPresent(this.currentController, this.currentSurface, jumpTarget);
      this.currentSurface.focus();
      return;
    }

    const token = ++this.mountSequence;
    this.pendingMountUri = undefined;
    for (;;) {
      if (this.currentController) {
        await this.currentController.whenSettled();
      }
      if (token !== this.mountSequence) {
        return;
      }

      this.pendingMountUri = uri;
      this.pendingMountSawChange = false;
      const snapshot = await this.bridge.getBufferSnapshot({ uri });
      if (token !== this.mountSequence) {
        return;
      }
      const bufferChangedWhileLoading = this.pendingMountSawChange;
      this.pendingMountUri = undefined;
      if (!snapshot) {
        return;
      }
      const typedWhileSnapshotWasLoading = this.currentController?.hasPendingEdits === true;
      if (typedWhileSnapshotWasLoading) {
        continue;
      }

      this.installMountedBuffer(uri, snapshot, jumpTarget);
      if (bufferChangedWhileLoading) {
        void this.resyncCurrentBuffer();
      }
      return;
    }
  }

  private emitStatus(message?: string): void {
    if (message !== undefined) {
      this.statusMessage = message;
    }
    this.onStatusChange({
      uri: this.currentUri,
      dirty: this.currentDirty,
      hasDiskConflict: this.currentConflict,
      authorityDisconnected: this.authorityDisconnected,
      message: this.statusMessage,
    });
  }

  private async runHistoryAction(direction: "undo" | "redo"): Promise<void> {
    if (!this.currentUri || !this.currentController || this.authorityDisconnected) {
      return;
    }
    const targetUri = this.currentUri;
    const controller = this.currentController;
    await controller.enqueueOrderedAction(async () => {
      if (this.currentUri !== targetUri || this.authorityDisconnected) {
        return;
      }
      try {
        if (direction === "undo") {
          await this.bridge.undo({ uri: targetUri });
        } else {
          await this.bridge.redo({ uri: targetUri });
        }
      } catch (error) {
        this.emitStatus(formatError(error));
      }
    });
  }

  private async resyncCurrentBuffer(): Promise<void> {
    if (!this.currentUri || this.authorityDisconnected) {
      return;
    }
    if (this.resyncInFlight) {
      return this.resyncInFlight;
    }
    const targetUri = this.currentUri;
    this.resyncInFlight = (async () => {
      try {
        const snapshot = await this.bridge.getBufferSnapshot({ uri: targetUri });
        if (!snapshot || !this.currentSurface || this.currentUri !== targetUri) {
          return;
        }
        this.currentDirty = snapshot.summary.dirty;
        this.currentConflict = snapshot.summary.hasDiskConflict;
        this.currentController?.setReadOnly(
          this.authorityDisconnected || snapshot.summary.readOnly,
        );
        this.currentSurface.resync(snapshot.content, snapshot.summary.rev, snapshot.selection);
        this.emitStatus("");
      } catch (error) {
        this.emitStatus(formatError(error));
      }
    })().finally(() => {
      this.resyncInFlight = undefined;
    });
    return this.resyncInFlight;
  }

  private installMountedBuffer(
    uri: DocumentUri,
    snapshot: BufferSnapshot,
    jumpTarget?: JumpTarget,
  ): void {
    this.currentSurface?.destroy();
    this.currentUri = uri;
    this.currentDirty = snapshot.summary.dirty;
    this.currentConflict = snapshot.summary.hasDiskConflict;

    const controller = this.createMountedController(uri, snapshot);
    const surface = this.mountSurface({
      controller,
      onSelectionChange: (selection) => {
        void this.bridge.updateSelection({ uri, selection }).catch(() => undefined);
      },
      onViewportChange: (viewport) => {
        void this.bridge.updateViewport(viewport).catch(() => undefined);
      },
    });
    this.currentController = controller;
    this.currentSurface = surface;
    applyJumpIfPresent(controller, surface, jumpTarget);
    surface.focus();
    this.emitStatus("");
  }

  private createMountedController(uri: DocumentUri, snapshot: BufferSnapshot): EditorController {
    const controller = new EditorController({
      uri,
      content: snapshot.content,
      rev: snapshot.summary.rev,
      selection: snapshot.selection,
      readOnly: snapshot.summary.readOnly,
      sessionPrefix: this.sessionPrefix,
      onSendEdit: (outbound) => {
        void this.bridge
          .applyRawChanges({
            uri,
            baseRev: outbound.baseRev,
            changes: outbound.changes,
            clientEditId: outbound.clientEditId,
            selectionAfter: controller.selection,
            groupable: true,
          })
          .then((outcome) => {
            if (!outcome.applied) {
              this.emitStatus(outcome.error ?? "Edit rejected; resyncing");
              void this.resyncCurrentBuffer();
            }
          })
          .catch((error: unknown) => {
            this.emitStatus(formatError(error));
            void this.resyncCurrentBuffer();
          });
      },
      onRequestResync: () => {
        void this.resyncCurrentBuffer();
      },
    });
    return controller;
  }

  private handleAuthorityEvent(event: AuthorityEvent): void {
    if (event.kind === "active_buffer_changed") {
      void this.mountBuffer(event.uri, { line: event.line, column: event.column });
      return;
    }
    if ("uri" in event && event.uri === this.pendingMountUri) {
      this.pendingMountSawChange = true;
      return;
    }
    if (event.kind === "buffer_committed" && event.uri === this.currentUri && this.currentSurface) {
      this.applyBufferCommitEvent(event);
      return;
    }
    if (event.kind === "disk_conflict" && event.uri === this.currentUri) {
      this.currentConflict = true;
      this.emitStatus("Disk conflict");
      return;
    }
    if (event.kind === "buffer_status_changed" && event.uri === this.currentUri) {
      this.currentDirty = event.dirty;
      this.currentConflict = event.hasDiskConflict;
      this.currentController?.setReadOnly(this.authorityDisconnected || event.readOnly);
      this.emitStatus("");
      return;
    }
    if (event.kind === "buffer_saved" && event.uri === this.currentUri) {
      this.currentDirty = event.dirty;
      this.currentConflict = false;
      this.emitStatus("Saved");
    }
  }

  private applyBufferCommitEvent(
    event: Extract<AuthorityEvent, { readonly kind: "buffer_committed" }>,
  ): void {
    this.currentDirty = event.dirty;
    this.currentConflict = event.hasDiskConflict;
    this.currentController?.setReadOnly(this.authorityDisconnected || event.readOnly);
    this.currentSurface?.receiveCommit({
      rev: event.rev,
      clientEditId: event.clientEditId,
      changes: event.changes,
    });
    const isAuthorityHumanAction =
      event.actorId === HUMAN_ACTOR_ID &&
      (event.clientEditId === undefined ||
        !event.clientEditId.startsWith(`${this.sessionPrefix}-`));
    if (
      isAuthorityHumanAction &&
      this.currentController &&
      this.currentSurface &&
      !this.currentController.hasUnconfirmedLocalEdits &&
      !this.currentController.isComposing
    ) {
      this.currentController.setSelection(event.humanSelection);
      this.currentSurface.revealSelection("nearest");
    }
    this.emitStatus("");
  }

  runMenuAction(action: MenuAction): void {
    if (action === "open") {
      void this.openFileDialog();
    } else if (action === "new") {
      void this.createUntitled();
    } else if (action === "save") {
      void this.save();
    } else if (action === "undo") {
      void this.undo();
    } else if (action === "redo") {
      void this.redo();
    } else if (action === "selectAll") {
      this.selectAll();
    }
  }
}
