import type { BrowserWindow } from "electron";
import type { MenuAction } from "../ipc.contract.ts";
import { menuActionForKeyChord } from "../shell-shortcuts.ts";

const PLATFORM = process.platform === "darwin" ? "mac" : "other";

export function runShortcutsPressedInPreviews(
  window: BrowserWindow,
  onAction: (action: MenuAction) => void,
): void {
  const { webContents } = window;
  webContents.on("before-input-event", (event, input) => {
    const { focusedFrame, mainFrame } = webContents;
    if (input.type !== "keyDown" || !focusedFrame || focusedFrame === mainFrame) {
      return;
    }
    const action = menuActionForKeyChord(
      {
        key: input.key,
        ctrlKey: input.control,
        metaKey: input.meta,
        shiftKey: input.shift,
        altKey: input.alt,
      },
      PLATFORM,
    );
    if (action && action !== "selectAll") {
      event.preventDefault();
      onAction(action);
    }
  });
}
