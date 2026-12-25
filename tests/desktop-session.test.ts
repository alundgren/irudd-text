import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  startWindowOverRealIpc,
  waitUntil,
  type WindowOverRealIpc,
} from "../simulation/window/window-over-real-ipc.ts";

const THREE_LINES = "alpha\nbeta\ngamma\n";

let openWindow: WindowOverRealIpc | undefined;

async function openEditor(
  files: Readonly<Record<string, string>> = { "notes.txt": THREE_LINES },
): Promise<WindowOverRealIpc> {
  openWindow = await startWindowOverRealIpc({ files, open: Object.keys(files)[0]! });
  return openWindow;
}

afterEach(async () => {
  await openWindow?.close();
  openWindow = undefined;
});

describe("desktop session against a real in-process authority", () => {
  it("shows the opened file and reports a clean buffer", async () => {
    const editor = await openEditor();

    expect(editor.editorText()).toBe(THREE_LINES);
    expect(editor.status().dirty).toBe(false);
    expect(editor.status().uri).toContain("notes.txt");
  });

  it("saves everything typed, even when save is pressed before the authority has confirmed the edits", async () => {
    const editor = await openEditor();

    editor.typeText("one ");
    editor.typeText("two ");
    editor.typeText("three ");
    await editor.session.activeFile?.save();

    expect(await fs.readFile(editor.filePath("notes.txt"), "utf8")).toBe(
      `one two three ${THREE_LINES}`,
    );
    expect(editor.status().dirty).toBe(false);
    expect(editor.status().problem).toBeUndefined();
  });

  it("shows an agent's edit next to the human's typing, and undo reverts only the human's edit", async () => {
    const editor = await openEditor();

    editor.typeText("HUMAN ");
    await waitUntil("the human edit is confirmed", () => !editor.controller().hasPendingEdits);
    const buffer = await editor.activeBuffer();
    const agentEdit = await editor.agent.call("editBuffer", {
      uri: buffer.uri,
      loadId: buffer.loadId,
      baseRev: buffer.rev,
      edits: [{ kind: "match", oldText: "gamma", newText: "AGENT" }],
    });
    expect(agentEdit.applied).toBe(true);
    await waitUntil(
      "the agent edit reaches the editor",
      () => editor.editorText() === "HUMAN alpha\nbeta\nAGENT\n",
    );

    await editor.session.undo();

    await waitUntil(
      "undo reverts the human edit only",
      () => editor.editorText() === "alpha\nbeta\nAGENT\n",
    );
  });

  it("drops a rejected edit and matches the authority again, then keeps accepting typing", async () => {
    const editor = await openEditor();

    editor.failNextEdit("authority refused the edit");
    editor.typeText("LOST ");
    await waitUntil(
      "the editor matches the authority again",
      () => editor.editorText() === THREE_LINES,
    );
    expect(editor.controller().hasPendingEdits).toBe(false);

    editor.typeText("KEPT ");
    await editor.session.activeFile?.save();

    expect(await fs.readFile(editor.filePath("notes.txt"), "utf8")).toBe(`KEPT ${THREE_LINES}`);
  });

  it("warns about a disk conflict on unsaved text and reloads the disk version on request", async () => {
    const editor = await openEditor();

    editor.typeText("UNSAVED ");
    await waitUntil("the buffer is dirty", () => editor.status().dirty);
    await fs.writeFile(editor.filePath("notes.txt"), "changed on disk\n", "utf8");
    await waitUntil("the conflict is reported", () => editor.status().hasDiskConflict);
    expect(editor.editorText()).toBe(`UNSAVED ${THREE_LINES}`);

    await editor.session.activeFile?.resolveDiskConflict("reload_disk");

    expect(editor.editorText()).toBe("changed on disk\n");
    expect(editor.status().hasDiskConflict).toBe(false);
    expect(editor.status().dirty).toBe(false);
  });

  it("keeps the unsaved text when the user chooses to keep the buffer in a disk conflict", async () => {
    const editor = await openEditor();

    editor.typeText("UNSAVED ");
    await waitUntil("the buffer is dirty", () => editor.status().dirty);
    await fs.writeFile(editor.filePath("notes.txt"), "changed on disk\n", "utf8");
    await waitUntil("the conflict is reported", () => editor.status().hasDiskConflict);

    await editor.session.activeFile?.resolveDiskConflict("keep_buffer");

    expect(editor.editorText()).toBe(`UNSAVED ${THREE_LINES}`);
    expect(editor.status().hasDiskConflict).toBe(false);
    expect(editor.status().dirty).toBe(true);
  });

  it("follows an agent that opens another file at a line, without losing unconfirmed typing", async () => {
    const editor = await openEditor({
      "notes.txt": THREE_LINES,
      "other.txt": "first\nsecond\nthird\n",
    });
    const notesUri = editor.status().uri!;

    editor.typeText("TYPED ");
    await editor.agent.call("openFile", {
      path: editor.filePath("other.txt"),
      line: 3,
      column: 2,
      activate: true,
    });
    await waitUntil("the editor shows the other file", () =>
      editor.editorText().startsWith("first"),
    );

    expect(editor.status().uri).toContain("other.txt");
    expect(editor.controller().selection.head).toBe("first\nsecond\nt".length);
    const notes = await editor.agent.call("getBufferSnapshot", { uri: notesUri });
    expect(notes?.content).toBe(`TYPED ${THREE_LINES}`);
  });

  it("shows a file that the authority opens", async () => {
    const editor = await openEditor({
      "notes.txt": THREE_LINES,
      "picked.txt": "picked content\n",
    });

    await editor.openFile("picked.txt");

    await waitUntil("the picked file is shown", () => editor.editorText() === "picked content\n");
  });

  it("stops accepting typing when the authority process is lost", async () => {
    const editor = await openEditor();

    editor.loseAuthority("Authority process exited unexpectedly (code 1).");

    expect(editor.status().authorityDisconnected).toBe(true);
    expect(editor.typeText("ignored")).toBe(false);
    expect(editor.editorText()).toBe(THREE_LINES);
  });

  it("undoes text typed before undo and keeps text typed right after while typing is unconfirmed", async () => {
    const editor = await openEditor();

    editor.typeText("A");
    const undoing = editor.session.undo();
    editor.typeText("B");
    await undoing;
    await editor.controller().whenSettled();

    expect(editor.editorText()).toBe(`B${THREE_LINES}`);
  });

  it("does not merge buffered typing across an undo barrier or drop repeated undo interleavings", async () => {
    const editor = await openEditor();

    editor.typeText("A1");
    editor.typeText("A2");
    const firstUndo = editor.session.undo();
    editor.typeText("B");
    const secondUndo = editor.session.undo();
    editor.typeText("C");
    await firstUndo;
    await secondUndo;
    await editor.controller().whenSettled();

    expect(editor.editorText()).toBe(`C${THREE_LINES}`);
  });

  it("switches between files without a second getBufferSnapshot roundtrip, including already-open and binary files", async () => {
    const editor = await openEditor({
      "notes.txt": THREE_LINES,
      "second.ts": "export const value = 42;\n",
      "binary.dat": "PNG\0\x01\x02\n",
    });
    const requestsBefore = editor.snapshotRequests().length;

    await editor.openFile("second.ts");
    await waitUntil(
      "second.ts is mounted",
      () => editor.editorText() === "export const value = 42;\n",
    );
    expect(editor.snapshotRequests().length).toBe(requestsBefore);

    await editor.openFile("binary.dat");
    await waitUntil(
      "binary.dat is mounted",
      () => editor.status().uri?.includes("binary.dat") === true,
    );
    expect(editor.editorText()).toBe("PNG\0\x01\x02\n");
    expect(editor.controller().readOnly).toBe(true);
    expect(editor.snapshotRequests().length).toBe(requestsBefore);

    await editor.openFile("notes.txt");
    await waitUntil(
      "already-open notes.txt is shown again",
      () => editor.editorText() === THREE_LINES,
    );
    expect(editor.snapshotRequests().length).toBe(requestsBefore);
  });

  it("falls back to getBufferSnapshot for files exceeding the inline snapshot bound", async () => {
    const hugeContent = `${"x".repeat(2_200_000)}\n`;
    const editor = await openEditor({
      "notes.txt": THREE_LINES,
      "huge.txt": hugeContent,
    });
    const requestsBefore = editor.snapshotRequests().length;

    await editor.openFile("huge.txt");
    await waitUntil("huge.txt is mounted", () => editor.editorText().length === hugeContent.length);
    expect(editor.snapshotRequests().length).toBe(requestsBefore + 1);
  });

  it("returns an inline snapshot from openFile only when includeSnapshot is requested", async () => {
    const editor = await openEditor({
      "notes.txt": THREE_LINES,
      "extra.txt": "extra line\n",
    });

    const withoutInline = await editor.agent.call("openFile", {
      path: editor.filePath("extra.txt"),
      activate: false,
    });
    expect(withoutInline.snapshot).toBeUndefined();

    const withInline = await editor.agent.call("openFile", {
      path: editor.filePath("extra.txt"),
      activate: false,
      includeSnapshot: true,
    });
    expect(withInline.snapshot?.content).toBe("extra line\n");
    expect(withInline.snapshot?.summary.uri).toBe(withInline.uri);
  });

  it("omits inline snapshots on active_buffer_changed for raster picture files", async () => {
    const editor = await openEditor({
      "notes.txt": THREE_LINES,
      "photo.png": "\x89PNG\r\n\x1a\n\0\0\0\rIHDR",
    });

    await editor.openFile("photo.png");
    await waitUntil(
      "photo.png active_buffer_changed settles",
      () => editor.status().uri?.endsWith("/photo.png") === true,
    );
    const event = editor
      .receivedEvents()
      .find(
        (candidate) =>
          candidate.kind === "active_buffer_changed" && candidate.uri.endsWith("/photo.png"),
      );
    expect(event?.kind === "active_buffer_changed" ? event.snapshot : "wrong").toBeUndefined();
  });
});
