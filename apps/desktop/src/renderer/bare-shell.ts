import "@irudd-text/editor-view/styles.css";
import { EditorSurface } from "@irudd-text/editor-view";
import { DesktopSession, type DesktopSessionStatus } from "./desktop-session.ts";
import { menuActionForKeyChord, type ShortcutPlatform } from "./shell-shortcuts.ts";

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing required bare-shell element #${id}.`);
  }
  return element as T;
}

const editorHost = requireElement<HTMLElement>("editorHost");
const activePathLabel = requireElement<HTMLElement>("activePath");
const statusText = requireElement<HTMLElement>("statusText");
const conflictBanner = requireElement<HTMLElement>("conflictBanner");
const openButton = requireElement<HTMLButtonElement>("openButton");
const newButton = requireElement<HTMLButtonElement>("newButton");
const saveButton = requireElement<HTMLButtonElement>("saveButton");
const reloadDiskButton = requireElement<HTMLButtonElement>("reloadDiskButton");
const keepBufferButton = requireElement<HTMLButtonElement>("keepBufferButton");

function renderBareShellStatus(status: DesktopSessionStatus): void {
  const dirtyMark = status.dirty ? " *" : "";
  activePathLabel.textContent = status.uri ? `${status.uri}${dirtyMark}` : "";
  conflictBanner.dataset["visible"] = status.hasDiskConflict ? "true" : "false";
  statusText.textContent = status.message;
}

const session = new DesktopSession({
  bridge: window.iruddDesktop,
  mountSurface: (options) =>
    new EditorSurface({
      container: editorHost,
      ...options,
    }),
  onStatusChange: renderBareShellStatus,
});

openButton.addEventListener("click", () => {
  void session.openFileDialog();
});
newButton.addEventListener("click", () => {
  void session.createUntitled();
});
saveButton.addEventListener("click", () => {
  void session.save();
});
reloadDiskButton.addEventListener("click", () => {
  void session.resolveDiskConflict("reload_disk");
});
keepBufferButton.addEventListener("click", () => {
  void session.resolveDiskConflict("keep_buffer");
});

const shortcutPlatform: ShortcutPlatform = navigator.platform.toLowerCase().includes("mac")
  ? "mac"
  : "other";
window.addEventListener("keydown", (event) => {
  if (event.isComposing) {
    return;
  }
  const action = menuActionForKeyChord(event, shortcutPlatform);
  if (action) {
    event.preventDefault();
    session.runMenuAction(action);
  }
});

void session.init();
