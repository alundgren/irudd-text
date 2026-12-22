import type { AuthorityEvent, BufferSnapshot, EditorStateSnapshot } from "@irudd-text/authority";
import type { DocumentUri, SelectionRange } from "@irudd-text/core";
import type { DesktopBridge } from "@irudd-text/desktop/src/ipc.contract.ts";
import type { DesktopSessionStatus } from "@irudd-text/desktop/src/renderer/session/desktop-session.ts";
import { waitForPendingWork } from "../engine/delivery-scheduler.ts";
import { HeadlessWindow } from "./headless-window.ts";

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
  readonly start: () => Promise<void>;
  readonly startupFinished: () => Promise<void>;
  readonly requestedSnapshots: () => readonly DocumentUri[];
  readonly sendEvent: (event: AuthorityEvent) => Promise<void>;
  readonly replyWithEditorState: (activeUri: DocumentUri) => Promise<void>;
  readonly replyToSnapshotRequest: (
    requestNumber: number,
    options?: SnapshotOptions,
  ) => Promise<void>;
  readonly startShowingFileA: () => Promise<void>;
  readonly status: () => DesktopSessionStatus;
  readonly editorText: () => string;
  readonly selection: () => SelectionRange;
}

export function startWindowWithHandReleasedReplies(): WindowWithHandReleasedReplies {
  const snapshotRequests: {
    readonly uri: DocumentUri;
    readonly reply: (snapshot: BufferSnapshot) => void;
  }[] = [];
  let releaseEditorState: (state: EditorStateSnapshot) => void = () => undefined;
  let sendEvent: (event: AuthorityEvent) => void = () => undefined;
  let starting: Promise<void> | undefined;

  const bridge: Partial<DesktopBridge> = {
    getEditorState: () =>
      new Promise((resolve) => {
        releaseEditorState = resolve;
      }),
    getBufferSnapshot: ({ uri }) =>
      new Promise((resolve) => {
        snapshotRequests.push({ uri, reply: resolve });
      }),
    updateSelection: () => Promise.resolve(),
    updateViewport: () => Promise.resolve(),
    onAuthorityEvent: (listener) => {
      sendEvent = listener;
      return () => undefined;
    },
    onMenuAction: () => () => undefined,
    onAuthorityLost: () => () => undefined,
  };
  const window = new HeadlessWindow({ bridge: bridge as DesktopBridge });

  const start = async (): Promise<void> => {
    starting = window.session.init();
    await waitForPendingWork();
  };
  const replyWithEditorState = async (activeUri: DocumentUri): Promise<void> => {
    releaseEditorState(editorStateShowing(activeUri));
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

  return {
    start,
    startupFinished: async () => {
      await starting;
    },
    requestedSnapshots: () => snapshotRequests.map((request) => request.uri),
    sendEvent: async (event) => {
      sendEvent(event);
      await waitForPendingWork();
    },
    replyWithEditorState,
    replyToSnapshotRequest,
    startShowingFileA: async () => {
      await start();
      await replyWithEditorState(FILE_A);
      await replyToSnapshotRequest(1);
      await starting;
    },
    status: () => window.requireStatus(),
    editorText: () => window.requireController().text.toString(),
    selection: () => window.requireController().selection,
  };
}
