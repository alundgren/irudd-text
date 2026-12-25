import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2] ?? "";
const { startWindowOverRealIpc } = await import(
  pathToFileURL(path.join(root, "simulation/window/window-over-real-ipc.ts")).href
);
const editor = await startWindowOverRealIpc({
  files: { "notes.txt": " morning" },
  open: "notes.txt",
});
editor.typeText("Good");
const undoing = editor.session.undo();
editor.typeText("Nice");
await undoing;
await editor.controller().whenSettled();
process.stdout.write(editor.editorText());
await editor.close();
process.exit(0);
