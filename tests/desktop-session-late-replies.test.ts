import { describe, expect, it } from "vite-plus/test";
import type { BufferSnapshotResponse, DesktopBridge } from "../apps/desktop/src/ipc.contract.ts";
import {
  DesktopSession,
  type DesktopSessionStatus,
} from "../apps/desktop/src/renderer/desktop-session.ts";
import type { AuthorityEvent, EditorStateSnapshot } from "../packages/authority/src/index.ts";
import type { DocumentUri } from "../packages/core/src/index.ts";
import type { EditorController } from "../packages/editor-view/src/index.ts";

const FILE_A: DocumentUri = "file:///workspace/a.txt";
const FILE_B: DocumentUri = "file:///workspace/b.txt";

interface SnapshotOptions {
  readonly content?: string;
  readonly rev?: number;
  readonly dirty?: boolean;
}

function snapshotOf(uri: DocumentUri, options: SnapshotOptions = {}): BufferSnapshotResponse {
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

function waitForPendingWork(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function startWindowWithManualReplies() {
  const snapshotRequests: {
    readonly uri: DocumentUri;
    readonly reply: (snapshot: BufferSnapshotResponse) => void;
  }[] = [];
  let replyWithEditorState: (state: EditorStateSnapshot) => void = () => undefined;
  let sendEvent: (event: AuthorityEvent) => void = () => undefined;
  let status: DesktopSessionStatus | undefined;
  let controller: EditorController | undefined;

  const bridge: Partial<DesktopBridge> = {
    getEditorState: () =>
      new Promise((resolve) => {
        replyWithEditorState = resolve;
      }),
    getBufferSnapshot: (uri) =>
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
  const session = new DesktopSession({
    bridge: bridge as DesktopBridge,
    mountSurface: (options) => {
      const mounted = options.controller;
      controller = mounted;
      return {
        focus: () => undefined,
        receiveCommit: (commit) => {
          mounted.receiveAuthorityCommit(commit);
        },
        resync: (content, rev, selection) => {
          mounted.resync(content, rev, selection);
        },
        revealSelection: () => undefined,
        refresh: () => undefined,
        destroy: () => undefined,
      };
    },
    onStatusChange: (nextStatus) => {
      status = nextStatus;
    },
  });

  const editorStateShowing = (activeUri: DocumentUri): EditorStateSnapshot => ({
    folders: [],
    buffers: [snapshotOf(FILE_A).summary, snapshotOf(FILE_B).summary],
    activeUri,
    windowAttached: false,
    viewport: undefined,
  });

  return {
    session,
    snapshotRequests,
    sendEvent: async (event: AuthorityEvent): Promise<void> => {
      sendEvent(event);
      await waitForPendingWork();
    },
    replyWithEditorState: async (activeUri: DocumentUri): Promise<void> => {
      replyWithEditorState(editorStateShowing(activeUri));
      await waitForPendingWork();
    },
    replyToSnapshotRequest: async (
      requestNumber: number,
      options?: SnapshotOptions,
    ): Promise<void> => {
      const request = snapshotRequests[requestNumber - 1]!;
      request.reply(snapshotOf(request.uri, options));
      await waitForPendingWork();
    },
    showFileA: async (): Promise<void> => {
      const starting = session.init();
      await waitForPendingWork();
      replyWithEditorState(editorStateShowing(FILE_A));
      await waitForPendingWork();
      snapshotRequests[0]!.reply(snapshotOf(FILE_A));
      await starting;
    },
    status: () => status!,
    editorText: () => controller!.text.toString(),
  };
}

describe("window replies that arrive after newer events", () => {
  it("starts on the buffer an event asked for while the first reply was on its way", async () => {
    const window = startWindowWithManualReplies();
    const starting = window.session.init();
    await waitForPendingWork();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.replyWithEditorState(FILE_A);
    await window.replyToSnapshotRequest(1);
    await starting;

    expect(window.snapshotRequests.map((request) => request.uri)).toEqual([FILE_B]);
    expect(window.status().uri).toBe(FILE_B);
  });

  it("fetches the buffer again when it changed during a switch that replaced an earlier switch", async () => {
    const window = startWindowWithManualReplies();
    await window.showFileA();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B, line: 1 });
    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B, line: 2 });
    await window.sendEvent({
      kind: "buffer_committed",
      uri: FILE_B,
      rev: 1,
      actorId: "agent:test:1",
      changes: [{ from: 0, to: 0, insert: "X" }],
      dirty: true,
      hasDiskConflict: false,
      humanSelection: { anchor: 0, head: 0 },
    });
    await window.replyToSnapshotRequest(2);
    await window.replyToSnapshotRequest(3);

    expect(window.snapshotRequests.map((request) => request.uri)).toEqual([
      FILE_A,
      FILE_B,
      FILE_B,
      FILE_B,
    ]);
    await window.replyToSnapshotRequest(4, { content: "Xone\n", rev: 1, dirty: true });
    expect(window.editorText()).toBe("Xone\n");
    expect(window.status().dirty).toBe(true);
  });

  it("fetches the buffer again when it was saved while it was still loading", async () => {
    const window = startWindowWithManualReplies();
    await window.showFileA();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.sendEvent({ kind: "buffer_saved", uri: FILE_B, rev: 0, dirty: false });
    await window.replyToSnapshotRequest(2, { dirty: true });
    expect(window.status().dirty).toBe(true);

    await window.replyToSnapshotRequest(3, { dirty: false });
    expect(window.status().uri).toBe(FILE_B);
    expect(window.status().dirty).toBe(false);
  });
});
