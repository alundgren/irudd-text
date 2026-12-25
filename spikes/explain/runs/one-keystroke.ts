import { startWindowOverRealIpc } from "../../../simulation/window/window-over-real-ipc.ts";

const editor = await startWindowOverRealIpc({ files: { "note.txt": "say " }, open: "note.txt" });
editor.controller().moveToLineColumn(1, 5);
editor.typeText("h");
editor.typeText("i");
await editor.controller().whenSettled();
process.stdout.write(editor.editorText());
await editor.close();
process.exit(0);
