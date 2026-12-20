import type { DocumentUri, SelectionRange, TextChange, ViewportSnapshot } from "@irudd-text/core";
import type {
  AuthorityEvent,
  BufferEditOutcome,
  EditorStateSnapshot,
  OpenBufferSummary,
  OpenFileResult,
  SaveBufferResult,
} from "@irudd-text/authority";

export interface ApplyRawChangesPayload {
  readonly uri: DocumentUri;
  readonly baseRev: number;
  readonly changes: readonly TextChange[];
  readonly clientEditId?: string | undefined;
  readonly selectionAfter?: SelectionRange | undefined;
  readonly groupable?: boolean | undefined;
}

export interface OpenFileOptions {
  readonly line?: number | undefined;
  readonly column?: number | undefined;
}

export interface SaveBufferOptions {
  readonly force?: boolean | undefined;
}

export interface BufferSnapshotResponse {
  readonly summary: OpenBufferSummary;
  readonly content: string;
  readonly selection: SelectionRange;
  readonly diskConflictContent?: string | undefined;
}

export type MenuAction = "new" | "open" | "save" | "undo" | "redo" | "selectAll";

export const IPC_INVOKE_CHANNELS = {
  getState: "irudd:getState",
  openFile: "irudd:openFile",
  openFileDialog: "irudd:openFileDialog",
  createUntitled: "irudd:createUntitled",
  getBufferSnapshot: "irudd:getBufferSnapshot",
  applyRawChanges: "irudd:applyRawChanges",
  saveBuffer: "irudd:saveBuffer",
  undo: "irudd:undo",
  redo: "irudd:redo",
  resolveDiskConflict: "irudd:resolveDiskConflict",
  updateSelection: "irudd:updateSelection",
  updateViewport: "irudd:updateViewport",
} as const;

export const IPC_EVENT_CHANNELS = {
  authorityEvent: "irudd:authorityEvent",
  menuAction: "irudd:menuAction",
  authorityLost: "irudd:authorityLost",
} as const;

export interface DesktopInvokeContract {
  readonly [IPC_INVOKE_CHANNELS.getState]: () => Promise<EditorStateSnapshot>;
  readonly [IPC_INVOKE_CHANNELS.openFile]: (
    filePath: string,
    options?: OpenFileOptions,
  ) => Promise<OpenFileResult>;
  readonly [IPC_INVOKE_CHANNELS.openFileDialog]: () => Promise<OpenFileResult | null>;
  readonly [IPC_INVOKE_CHANNELS.createUntitled]: (content?: string) => Promise<OpenFileResult>;
  readonly [IPC_INVOKE_CHANNELS.getBufferSnapshot]: (
    uri: DocumentUri,
  ) => Promise<BufferSnapshotResponse | null>;
  readonly [IPC_INVOKE_CHANNELS.applyRawChanges]: (
    payload: ApplyRawChangesPayload,
  ) => Promise<BufferEditOutcome>;
  readonly [IPC_INVOKE_CHANNELS.saveBuffer]: (
    uri: DocumentUri,
    options?: SaveBufferOptions,
  ) => Promise<SaveBufferResult>;
  readonly [IPC_INVOKE_CHANNELS.undo]: (uri: DocumentUri) => Promise<BufferEditOutcome>;
  readonly [IPC_INVOKE_CHANNELS.redo]: (uri: DocumentUri) => Promise<BufferEditOutcome>;
  readonly [IPC_INVOKE_CHANNELS.resolveDiskConflict]: (
    uri: DocumentUri,
    resolution: "keep_buffer" | "reload_disk",
  ) => Promise<OpenBufferSummary>;
  readonly [IPC_INVOKE_CHANNELS.updateSelection]: (
    uri: DocumentUri,
    selection: SelectionRange,
  ) => Promise<void>;
  readonly [IPC_INVOKE_CHANNELS.updateViewport]: (snapshot: ViewportSnapshot) => Promise<void>;
}

export interface DesktopEventPayloads {
  readonly [IPC_EVENT_CHANNELS.authorityEvent]: AuthorityEvent;
  readonly [IPC_EVENT_CHANNELS.menuAction]: MenuAction;
  readonly [IPC_EVENT_CHANNELS.authorityLost]: string;
}

export type DesktopInvokeChannel = keyof DesktopInvokeContract;
export type DesktopEventChannel = keyof DesktopEventPayloads;

export interface DesktopBridge {
  readonly getState: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.getState];
  readonly openFile: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.openFile];
  readonly openFileDialog: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.openFileDialog];
  readonly createUntitled: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.createUntitled];
  readonly getBufferSnapshot: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.getBufferSnapshot];
  readonly applyRawChanges: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.applyRawChanges];
  readonly saveBuffer: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.saveBuffer];
  readonly undo: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.undo];
  readonly redo: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.redo];
  readonly resolveDiskConflict: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.resolveDiskConflict];
  readonly updateSelection: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.updateSelection];
  readonly updateViewport: DesktopInvokeContract[typeof IPC_INVOKE_CHANNELS.updateViewport];
  onAuthorityEvent(listener: (event: AuthorityEvent) => void): () => void;
  onMenuAction(listener: (action: MenuAction) => void): () => void;
  onAuthorityLost(listener: (reason: string) => void): () => void;
}
