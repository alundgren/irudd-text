import {
  HUMAN_ACTOR_ID,
  type ChangeSet,
  type DocumentUri,
  type SelectionRange,
  type ViewportSnapshot,
} from "@irudd-text/core";
import type { AuthorityEvent, BufferSnapshot } from "@irudd-text/authority";
import { EditorController, type IncomingCommit } from "@irudd-text/editor-view";
import type { DesktopBridge } from "../../ipc.contract.ts";

export interface FileStatus {
  readonly uri: DocumentUri;
  readonly dirty: boolean;
  readonly hasDiskConflict: boolean;
  readonly readOnly: boolean;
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
  reportViewport(): void;
  moveTo(uri: DocumentUri): void;
  textChanged(change: ChangeSet | undefined): void;
  destroy(): void;
}

export interface MountSurfaceOptions {
  readonly controller: EditorController;
  readonly onSelectionChange: (selection: SelectionRange) => void;
  readonly onViewportChange: (viewport: ViewportSnapshot) => void;
}

export interface OpenFileOptions {
  readonly bridge: DesktopBridge;
  readonly uri: DocumentUri;
  readonly snapshot: BufferSnapshot;
  readonly sessionPrefix: string;
  readonly mountSurface: (options: MountSurfaceOptions) => MountedEditorSurface;
  readonly onStatusChange: (status: FileStatus) => void;
  readonly onProblem: (problem: string) => void;
  readonly isActive: (uri: DocumentUri) => boolean;
}

export type FileEvent = Extract<AuthorityEvent, { readonly uri: DocumentUri }>;

export function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class OpenFile {
  readonly controller: EditorController;
  readonly surface: MountedEditorSurface;
  private readonly options: OpenFileOptions;
  private dirty: boolean;
  private conflict: boolean;
  private authorityLost = false;
  private resyncInFlight: Promise<void> | undefined;
  private eventsDuringResync: FileEvent[] = [];
  private isDestroyed = false;
  private lastSentSelection: SelectionRange | undefined;
  private lastNotifiedStatus: FileStatus | undefined;

  constructor(options: OpenFileOptions) {
    const { snapshot } = options;
    this.options = options;
    this.dirty = snapshot.summary.dirty;
    this.conflict = snapshot.summary.hasDiskConflict;
    this.lastSentSelection = snapshot.selection;
    this.controller = this.createController(snapshot);
    this.surface = options.mountSurface({
      controller: this.controller,
      onSelectionChange: (selection) => {
        if (
          this.lastSentSelection &&
          this.lastSentSelection.anchor === selection.anchor &&
          this.lastSentSelection.head === selection.head
        ) {
          return;
        }
        this.lastSentSelection = selection;
        void options.bridge.updateSelection({ uri: this.uri, selection }).catch(() => undefined);
      },
      onViewportChange: (viewport) => {
        if (options.isActive(this.uri)) {
          void options.bridge.updateViewport(viewport).catch(() => undefined);
        }
      },
    });
    this.statusChanged();
  }

  get uri(): DocumentUri {
    return this.controller.uri;
  }

  moveTo(uri: DocumentUri): void {
    this.surface.moveTo(uri);
  }

  get status(): FileStatus {
    return {
      uri: this.uri,
      dirty: this.dirty,
      hasDiskConflict: this.conflict,
      readOnly: this.controller.readOnly,
    };
  }

  get selection(): SelectionRange {
    return this.controller.selection;
  }

  select(selection: SelectionRange): void {
    this.controller.setSelection(selection);
    this.surface.refresh();
    this.surface.revealSelection("nearest");
  }

  jumpTo(target: JumpTarget): void {
    if (target.line === undefined) {
      this.surface.revealSelection("nearest");
      return;
    }
    this.controller.moveToLineColumn(target.line, target.column ?? 1);
    this.surface.revealSelection("center");
  }

  loseAuthority(): void {
    this.authorityLost = true;
    this.controller.setReadOnly(true);
    this.statusChanged();
  }

  async save(): Promise<DocumentUri | undefined> {
    if (this.authorityLost) {
      return undefined;
    }
    await this.controller.whenSettled();
    let savedUri: DocumentUri | undefined;
    await this.reportFailure(async () => {
      if (this.uri.startsWith("untitled:")) {
        savedUri = (await this.options.bridge.saveUntitledFile({ uri: this.uri }))?.uri;
        return;
      }
      const result = await this.options.bridge.saveBuffer({ uri: this.uri });
      if (result.saved) {
        savedUri = this.uri;
      } else if (!result.conflict) {
        this.reportProblem(result.error ?? "The file could not be saved.");
      }
    });
    return savedUri;
  }

  async runHistoryAction(direction: "undo" | "redo"): Promise<void> {
    if (this.authorityLost) {
      return;
    }
    await this.controller.enqueueOrderedAction(async () => {
      if (!this.authorityLost) {
        await this.reportFailure(async () => {
          await this.options.bridge[direction]({ uri: this.uri });
        });
      }
    });
  }

  async resolveDiskConflict(resolution: "keep_buffer" | "reload_disk"): Promise<void> {
    if (!this.authorityLost) {
      await this.reportFailure(async () => {
        await this.options.bridge.resolveDiskConflict({ uri: this.uri, resolution });
      });
    }
  }

  selectAll(): void {
    this.controller.selectAll();
    this.surface.refresh();
  }

  handleEvent(event: FileEvent): void {
    if (this.resyncInFlight) {
      this.eventsDuringResync.push(event);
    }
    this.applyEvent(event);
  }

  private applyEvent(event: FileEvent): void {
    switch (event.kind) {
      case "buffer_committed":
        this.receiveCommit(event);
        return;
      case "disk_conflict":
        this.conflict = true;
        this.statusChanged();
        return;
      case "buffer_status_changed":
        this.dirty = event.dirty;
        this.conflict = event.hasDiskConflict;
        this.setReadOnly(event.readOnly);
        this.statusChanged();
        return;
      case "buffer_saved":
        this.dirty = event.dirty;
        this.conflict = false;
        this.statusChanged();
        return;
      default:
    }
  }

  resync(): Promise<void> {
    if (this.authorityLost) {
      return Promise.resolve();
    }
    if (!this.resyncInFlight) {
      this.eventsDuringResync = [];
      const fetching = this.fetchAgain().finally(() => {
        if (this.resyncInFlight === fetching) {
          this.resyncInFlight = undefined;
        }
      });
      this.resyncInFlight = fetching;
    }
    return this.resyncInFlight;
  }

  destroy(): void {
    this.isDestroyed = true;
    this.surface.destroy();
  }

  private async fetchAgain(): Promise<void> {
    await this.reportFailure(async () => {
      const snapshot = await this.options.bridge.getBufferSnapshot({ uri: this.uri });
      if (!snapshot || this.isDestroyed) {
        return;
      }
      this.dirty = snapshot.summary.dirty;
      this.conflict = snapshot.summary.hasDiskConflict;
      this.setReadOnly(snapshot.summary.readOnly);
      this.surface.resync(snapshot.content, snapshot.summary.rev, snapshot.selection);
      this.statusChanged();
      this.resyncInFlight = undefined;
      for (const event of this.eventsDuringResync.splice(0)) {
        this.handleEvent(event);
      }
    });
  }

  private async reportFailure(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.reportProblem(formatError(error));
    }
  }

  private reportProblem(problem: string): void {
    if (!this.isDestroyed && !this.authorityLost) {
      this.options.onProblem(problem);
    }
  }

  private statusChanged(): void {
    const next = this.status;
    const prev = this.lastNotifiedStatus;
    if (
      prev &&
      prev.uri === next.uri &&
      prev.dirty === next.dirty &&
      prev.hasDiskConflict === next.hasDiskConflict &&
      prev.readOnly === next.readOnly
    ) {
      return;
    }
    this.lastNotifiedStatus = next;
    this.options.onStatusChange(next);
  }

  private setReadOnly(readOnly: boolean): void {
    this.controller.setReadOnly(this.authorityLost || readOnly);
  }

  private receiveCommit(
    event: Extract<AuthorityEvent, { readonly kind: "buffer_committed" }>,
  ): void {
    this.dirty = event.dirty;
    this.conflict = event.hasDiskConflict;
    this.setReadOnly(event.readOnly);
    const isNews = event.rev > this.controller.rev;
    this.surface.receiveCommit({
      rev: event.rev,
      clientEditId: event.clientEditId,
      changes: event.changes,
    });
    const wasTypedHere = event.clientEditId?.startsWith(`${this.options.sessionPrefix}-`) === true;
    if (
      isNews &&
      event.actorId === HUMAN_ACTOR_ID &&
      !wasTypedHere &&
      !this.controller.hasUnconfirmedLocalEdits &&
      !this.controller.isComposing
    ) {
      this.controller.setSelection(event.humanSelection);
      this.surface.revealSelection("nearest");
    }
    this.statusChanged();
  }

  private createController(snapshot: BufferSnapshot): EditorController {
    const { bridge, uri, sessionPrefix } = this.options;
    const controller: EditorController = new EditorController({
      uri,
      content: snapshot.content,
      rev: snapshot.summary.rev,
      selection: snapshot.selection,
      readOnly: snapshot.summary.readOnly,
      sessionPrefix,
      onTextChange: (change) => {
        this.surface.textChanged(change);
      },
      onSendEdit: (outbound) => {
        const selectionAfter = controller.selection;
        this.lastSentSelection = selectionAfter;
        void bridge
          .applyRawChanges({
            uri: controller.uri,
            baseRev: outbound.baseRev,
            changes: outbound.changes,
            clientEditId: outbound.clientEditId,
            selectionAfter,
            groupable: true,
          })
          .then((outcome) => {
            if (!outcome.applied) {
              this.reportProblem(outcome.error ?? "The last change could not be made.");
              void this.resync();
            }
          })
          .catch((error: unknown) => {
            this.reportProblem(formatError(error));
            void this.resync();
          });
      },
      onRequestResync: () => {
        void this.resync();
      },
    });
    return controller;
  }
}
