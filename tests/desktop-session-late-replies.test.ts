import { describe, expect, it } from "vite-plus/test";
import {
  FILE_A,
  FILE_B,
  startWindowWithHandReleasedReplies,
} from "../simulation/window/window-with-hand-released-replies.ts";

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

  it("fetches the buffer again when it changed during a switch that replaced an earlier switch", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B, line: 1 });
    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B, line: 2 });
    await window.sendEvent({
      kind: "buffer_committed",
      uri: FILE_B,
      rev: 1,
      actorId: "agent:test:1",
      changes: [{ from: 0, to: 0, insert: "X" }],
      dirty: true,
      readOnly: false,
      hasDiskConflict: false,
      humanSelection: { anchor: 0, head: 0 },
    });
    await window.replyToSnapshotRequest(2);
    await window.replyToSnapshotRequest(3);

    expect(window.requestedSnapshots()).toEqual([FILE_A, FILE_B, FILE_B, FILE_B]);
    await window.replyToSnapshotRequest(4, { content: "Xone\n", rev: 1, dirty: true });
    expect(window.editorText()).toBe("Xone\n");
    expect(window.status().dirty).toBe(true);
  });

  it("fetches the buffer again when it was saved while it was still loading", async () => {
    const window = startWindowWithHandReleasedReplies();
    await window.startShowingFileA();

    await window.sendEvent({ kind: "active_buffer_changed", uri: FILE_B });
    await window.sendEvent({ kind: "buffer_saved", uri: FILE_B, rev: 0, dirty: false });
    await window.replyToSnapshotRequest(2, { dirty: true });
    expect(window.status().dirty).toBe(true);

    await window.replyToSnapshotRequest(3, { dirty: false });
    expect(window.status().uri).toBe(FILE_B);
    expect(window.status().dirty).toBe(false);
  });
});
