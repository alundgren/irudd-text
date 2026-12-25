import type { AuthorityEvent } from "../packages/authority/src/index.ts";
import { HUMAN_ACTOR_ID } from "@irudd-text/core";
import { describe, expect, it } from "vite-plus/test";
import {
  FILE_A,
  FILE_B,
  startWindowWithHandReleasedReplies,
} from "../simulation/window/window-with-hand-released-replies.ts";

const COMMIT_OF_X_TO_FILE_B: AuthorityEvent = {
  kind: "buffer_committed",
  uri: FILE_B,
  rev: 1,
  actorId: "agent:test:1",
  changes: [{ from: 0, to: 0, insert: "X" }],
  dirty: true,
  readOnly: false,
  hasDiskConflict: false,
  humanSelection: { anchor: 0, head: 0 },
};

describe("window replies that arrive after newer events", () => {
  it("starts on the buffer an event asked for while the first reply was on its way", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.start();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.replyWithEditorState(FILE_A);
    await window.replyToSnapshotRequest(1);
    await window.startupFinished();

    expect(window.requestedSnapshots()).toEqual([FILE_B]);
    expect(window.status().uri).toBe(FILE_B);
  });

  it("adds a change that arrived while the buffer was still loading, without fetching it again", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B, line: 1 });
    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B, line: 2 });
    await window.sendEvent(COMMIT_OF_X_TO_FILE_B);
    await window.replyToSnapshotRequest(2);

    expect(window.requestedSnapshots()).toEqual([FILE_A, FILE_B]);
    expect(window.editorText()).toBe("Xone\n");
    expect(window.status().dirty).toBe(true);
  });

  it("does not add a change twice when the loaded buffer already has it", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.sendEvent(COMMIT_OF_X_TO_FILE_B);
    await window.replyToSnapshotRequest(2, { content: "Xone\n", rev: 1, dirty: true });

    expect(window.requestedSnapshots()).toEqual([FILE_A, FILE_B]);
    expect(window.editorText()).toBe("Xone\n");
    expect(window.status().dirty).toBe(true);
  });

  it("shows a buffer as saved when it was saved while it was still loading", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.sendEvent({ kind: "buffer_saved", uri: FILE_B, rev: 0, dirty: false });
    await window.replyToSnapshotRequest(2, { dirty: true });

    expect(window.status().uri).toBe(FILE_B);
    expect(window.status().dirty).toBe(false);
  });

  it("does not bring back a buffer that was closed while it was still loading", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.sendEvent({ kind: "buffer_closed", uri: FILE_B });
    await window.replyToSnapshotRequest(2, { content: "old\n" });
    expect(window.status().uri).toBe(FILE_A);

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.replyToSnapshotRequest(3, { content: "new\n" });
    expect(window.editorText()).toBe("new\n");
  });

  it("keeps a change that overtook the reply to a request for the whole text", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();
    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.replyToSnapshotRequest(2);

    await window.sendEvent({ ...COMMIT_OF_X_TO_FILE_B, rev: 2 });
    await window.sendEvent({ ...COMMIT_OF_X_TO_FILE_B, rev: 3 });
    await window.replyToSnapshotRequest(3, { content: "Xone\n", rev: 2, dirty: true });

    expect(window.requestedSnapshots()).toEqual([FILE_A, FILE_B, FILE_B]);
    expect(window.editorText()).toBe("XXone\n");
  });

  it("asks again when the whole text still misses a change that came after it", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();
    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.replyToSnapshotRequest(2);

    await window.sendEvent({ ...COMMIT_OF_X_TO_FILE_B, rev: 2 });
    await window.sendEvent({ ...COMMIT_OF_X_TO_FILE_B, rev: 3 });
    await window.replyToSnapshotRequest(3, { content: "Xone\n", rev: 1, dirty: true });
    await window.replyToSnapshotRequest(4, { content: "XXXone\n", rev: 3, dirty: true });

    expect(window.requestedSnapshots()).toEqual([FILE_A, FILE_B, FILE_B, FILE_B]);
    expect(window.editorText()).toBe("XXXone\n");
  });

  it("still knows about a conflict found while the whole text was on its way", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();
    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.replyToSnapshotRequest(2);

    await window.sendEvent({ ...COMMIT_OF_X_TO_FILE_B, rev: 2 });
    await window.sendEvent({ kind: "disk_conflict", uri: FILE_B, detectedAtMs: 0 });
    await window.replyToSnapshotRequest(3, { content: "XXone\n", rev: 2, dirty: true });

    expect(window.status().hasDiskConflict).toBe(true);
  });

  it("says so when the whole text cannot be fetched again", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    await window.sendEvent({ ...COMMIT_OF_X_TO_FILE_B, uri: FILE_A, rev: 5 });
    await window.failSnapshotRequest(2, "The file is gone.");

    expect(window.status().problem).toBe("The file is gone.");
  });

  it("does not move the cursor back for a change the whole text already has", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();
    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.replyToSnapshotRequest(2);

    await window.sendEvent({ ...COMMIT_OF_X_TO_FILE_B, rev: 2 });
    await window.sendEvent({
      ...COMMIT_OF_X_TO_FILE_B,
      rev: 3,
      actorId: HUMAN_ACTOR_ID,
      humanSelection: { anchor: 3, head: 3 },
    });
    await window.replyToSnapshotRequest(3, { content: "XXXone\n", rev: 3, dirty: true });

    expect(window.selection()).toEqual({ anchor: 0, head: 0 });
  });

  it("mounts immediately from an inline snapshot on active_buffer_changed without requesting getBufferSnapshot", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    await window.sendEvent({
      kind: "active_buffer_changed",
      uri: FILE_B,
      snapshot: window.snapshotOf(FILE_B, { content: "inline text\n", rev: 0 }),
    });

    expect(window.requestedSnapshots()).toEqual([FILE_A]);
    expect(window.status().uri).toBe(FILE_B);
    expect(window.editorText()).toBe("inline text\n");
  });

  it("replays concurrent edits and drops a pending snapshot if the buffer closes before load", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    window.session.acceptSnapshot(FILE_B, window.snapshotOf(FILE_B, { content: "one\n", rev: 0 }));
    await window.sendEvent(COMMIT_OF_X_TO_FILE_B);
    await window.session.mountBuffer(FILE_B);

    expect(window.requestedSnapshots()).toEqual([FILE_A]);
    expect(window.editorText()).toBe("Xone\n");
    expect(window.status().dirty).toBe(true);

    await window.sendEvent({ kind: "buffer_closed", uri: FILE_B });
    window.session.acceptSnapshot(
      FILE_B,
      window.snapshotOf(FILE_B, { content: "stale\n", rev: 0 }),
    );
    await window.sendEvent({ kind: "buffer_closed", uri: FILE_B });
    const loading = window.session.mountBuffer(FILE_B);
    await window.replyToSnapshotRequest(2, { content: "fresh\n", rev: 0 });
    await loading;

    expect(window.requestedSnapshots()).toEqual([FILE_A, FILE_B]);
    expect(window.editorText()).toBe("fresh\n");
  });

  it("replays concurrent edits, status changes, and closes arriving before openAndLoad resolves", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    const opening = window.session.openAndLoad(FILE_B);
    await window.sendEvent(COMMIT_OF_X_TO_FILE_B);
    await window.sendEvent({ kind: "disk_conflict", uri: FILE_B, detectedAtMs: 0 });
    await window.replyToOpenRequest(1, { content: "one\n", rev: 0 });
    const file = await opening;

    expect(window.requestedOpens()).toEqual([FILE_B]);
    expect(window.requestedSnapshots()).toEqual([FILE_A]);
    expect(file?.controller.text.toString()).toBe("Xone\n");
    expect(file?.status.dirty).toBe(true);
    expect(file?.status.hasDiskConflict).toBe(true);

    window.session.forget(FILE_B);
    const reopening = window.session.openAndLoad(FILE_B);
    await window.sendEvent({ kind: "buffer_closed", uri: FILE_B });
    await window.replyToOpenRequest(2, { content: "zombie\n", rev: 0 });

    expect(await reopening).toBeUndefined();
    expect(window.session.fileAt(FILE_B)).toBeUndefined();
  });

  it("follows an entry_moved event arriving while openAndLoad is in flight", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();
    const movedUri = "file:///workspace/b-renamed.txt" as const;

    const opening = window.session.openAndLoad(FILE_B);
    await window.sendEvent({
      kind: "entry_moved",
      move: { from: FILE_B, to: movedUri },
      folders: [],
    });
    await window.sendEvent({ ...COMMIT_OF_X_TO_FILE_B, uri: movedUri });
    await window.replyToOpenRequest(1, { uri: FILE_B, content: "one\n", rev: 0 });
    const file = await opening;

    expect(file?.uri).toBe(movedUri);
    expect(file?.controller.text.toString()).toBe("Xone\n");
    expect(window.session.fileAt(movedUri)).toBe(file);
    expect(window.session.fileAt(FILE_B)).toBeUndefined();
  });

  it("does not overwrite an existing pending snapshot and lets dropPendingSnapshot discard unconsumed entries", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    window.session.acceptSnapshot(FILE_B, window.snapshotOf(FILE_B, { content: "one\n", rev: 0 }));
    await window.sendEvent(COMMIT_OF_X_TO_FILE_B);
    window.session.acceptSnapshot(
      FILE_B,
      window.snapshotOf(FILE_B, { content: "stale\n", rev: 0 }),
    );
    await window.session.mountBuffer(FILE_B);

    expect(window.requestedSnapshots()).toEqual([FILE_A]);
    expect(window.editorText()).toBe("Xone\n");

    window.session.dropPendingSnapshot(FILE_B);
    expect(window.session.fileAt(FILE_B)).toBeDefined();

    window.session.forget(FILE_B);
    window.session.acceptSnapshot(
      FILE_B,
      window.snapshotOf(FILE_B, { content: "abandoned\n", rev: 0 }),
    );
    window.session.dropPendingSnapshot(FILE_B);
    const loading = window.session.mountBuffer(FILE_B);
    await window.replyToSnapshotRequest(2, { content: "fresh\n", rev: 0 });
    await loading;

    expect(window.requestedSnapshots()).toEqual([FILE_A, FILE_B]);
    expect(window.editorText()).toBe("fresh\n");
  });
});
