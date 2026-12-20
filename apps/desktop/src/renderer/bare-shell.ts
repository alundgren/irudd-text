import type { DesktopBridge } from "../ipc-contract.ts";
import { DesktopSession, type DesktopSessionStatus } from "./desktop-session.ts";

declare global {
  interface Window {
    readonly iruddDesktop: DesktopBridge;
  }
}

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
  editorHost,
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

void session.init();
