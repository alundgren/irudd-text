import type {
  AuthorityEvent,
  BufferSnapshot,
  EditorStateSnapshot,
  OpenFileResult,
} from "@irudd-text/authority";
import type { DocumentUri, SelectionRange } from "@irudd-text/core";
import type { DesktopBridge } from "@irudd-text/desktop/src/ipc.contract.ts";
import { waitForPendingWork } from "../engine/delivery-scheduler.ts";
import { HeadlessWindow, type ShownFileStatus } from "./headless-window.ts";

export const FILE_A: DocumentUri = "file:///workspace/a.txt";
export const FILE_B: DocumentUri = "file:///workspace/b.txt";

export interface SnapshotOptions {
  readonly content?: string;
  readonly rev?: number;
  readonly dirty?: boolean;
}

function snapshotOf(uri: DocumentUri, options: SnapshotOptions = {}): BufferSnapshot {
  const content = options.content ?? "one\n";
  return {
    summary: {
      uri,
      loadId: `load-of-${uri}`,
      rev: options.rev ?? 0,
      lineCount: content.split("\n").length,
      dirty: options.dirty ?? false,
      readOnly: false,
      hasDiskConflict: false,
    },
    content,
    selection: { anchor: 0, head: 0 },
  };
}

function editorStateShowing(activeUri: DocumentUri): EditorStateSnapshot {
  return {
    folders: [],
    buffers: [snapshotOf(FILE_A).summary, snapshotOf(FILE_B).summary],
    activeUri,
    windowAttached: false,
    viewport: undefined,
  };
}

export interface WindowWithHandReleasedReplies {
  readonly session: HeadlessWindow["session"];
  readonly start: () => Promise<void>;
  readonly startupFinished: () => Promise<void>;
  readonly requestedSnapshots: () => readonly DocumentUri[];
  readonly requestedOpens: () => readonly string[];
  readonly sendEvent: (event: AuthorityEvent) => Promise<void>;
  readonly snapshotOf: (uri: DocumentUri, options?: SnapshotOptions) => BufferSnapshot;
  readonly replyWithEditorState: (activeUri: DocumentUri) => Promise<void>;
  readonly replyToOpenRequest: (
    requestNumber: number,
    options?: SnapshotOptions & { readonly uri?: DocumentUri; readonly includeSnapshot?: boolean },
  ) => Promise<void>;
  readonly replyToSnapshotRequest: (
    requestNumber: number,
    options?: SnapshotOptions,
  ) => Promise<void>;
  readonly failSnapshotRequest: (requestNumber: number, reason: string) => Promise<void>;
  readonly startShowingFileA: () => Promise<void>;
  readonly status: () => ShownFileStatus;
  readonly editorText: () => string;
  readonly selection: () => SelectionRange;
}

export function startWindowWithHandReleasedReplies(): WindowWithHandReleasedReplies {
  const snapshotRequests: {
    readonly uri: DocumentUri;
    readonly reply: (snapshot: BufferSnapshot) => void;
    readonly fail: (error: Error) => void;
  }[] = [];
  const openRequests: {
    readonly path: string;
    readonly includeSnapshot: boolean;
    readonly reply: (result: OpenFileResult) => void;
    readonly fail: (error: Error) => void;
  }[] = [];
  let releaseEditorState: (state: EditorStateSnapshot) => void = () => undefined;
  let sendEvent: (event: AuthorityEvent) => void = () => undefined;
  let starting: Promise<void> | undefined;

  const bridge: Partial<DesktopBridge> = {
    getEditorState: () =>
      new Promise((resolve) => {
        releaseEditorState = resolve;
      }),
    openFile: ({ path, includeSnapshot }) =>
      new Promise((resolve, reject) => {
        openRequests.push({
          path,
          includeSnapshot: includeSnapshot === true,
          reply: resolve,
          fail: reject,
        });
      }),
    getBufferSnapshot: ({ uri }) =>
      new Promise((resolve, reject) => {
        snapshotRequests.push({ uri, reply: resolve, fail: reject });
      }),
    updateSelection: () => Promise.resolve(),
    updateViewport: () => Promise.resolve(),
    onAuthorityEvent: (listener) => {
      sendEvent = listener;
      return () => undefined;
    },
    onAuthorityLost: () => () => undefined,
  };
  const window = new HeadlessWindow({ bridge: bridge as DesktopBridge });

  const start = async (): Promise<void> => {
    starting = window.showActiveFile();
    await waitForPendingWork();
  };
  const replyWithEditorState = async (activeUri: DocumentUri): Promise<void> => {
    releaseEditorState(editorStateShowing(activeUri));
    await waitForPendingWork();
  };
  const replyToOpenRequest = async (
    requestNumber: number,
    options?: SnapshotOptions & { readonly uri?: DocumentUri; readonly includeSnapshot?: boolean },
  ): Promise<void> => {
    const request = openRequests[requestNumber - 1]!;
    const uri = options?.uri ?? (request.path as DocumentUri);
    const snapshot = snapshotOf(uri, options);
    const withSnapshot = options?.includeSnapshot ?? request.includeSnapshot;
    request.reply({
      ...snapshot.summary,
      recoveredFromStore: false,
      selection: snapshot.selection,
      ...(withSnapshot ? { snapshot } : {}),
    });
    await waitForPendingWork();
  };
  const replyToSnapshotRequest = async (
    requestNumber: number,
    options?: SnapshotOptions,
  ): Promise<void> => {
    const request = snapshotRequests[requestNumber - 1]!;
    request.reply(snapshotOf(request.uri, options));
    await waitForPendingWork();
  };
  const failSnapshotRequest = async (requestNumber: number, reason: string): Promise<void> => {
    snapshotRequests[requestNumber - 1]!.fail(new Error(reason));
    await waitForPendingWork();
  };

  return {
    session: window.session,
    start,
    startupFinished: async () => {
      await starting;
    },
    requestedSnapshots: () => snapshotRequests.map((request) => request.uri),
    requestedOpens: () => openRequests.map((request) => request.path),
    sendEvent: async (event) => {
      sendEvent(event);
      await waitForPendingWork();
    },
    snapshotOf,
    replyWithEditorState,
    replyToOpenRequest,
    replyToSnapshotRequest,
    failSnapshotRequest,
    startShowingFileA: async () => {
      await start();
      await replyWithEditorState(FILE_A);
      await replyToSnapshotRequest(1);
      await starting;
    },
    status: () => window.status,
    editorText: () => window.requireController().text.toString(),
    selection: () => window.requireController().selection,
  };
}
