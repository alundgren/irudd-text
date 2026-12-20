import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  IPC_EVENT_CHANNELS,
  IPC_INVOKE_CHANNELS,
  type DesktopBridge,
  type DesktopEventChannel,
  type DesktopEventPayloads,
  type DesktopInvokeChannel,
  type DesktopInvokeContract,
} from "../ipc.contract.ts";

function invoke<K extends DesktopInvokeChannel>(
  channel: K,
  ...args: Parameters<DesktopInvokeContract[K]>
): ReturnType<DesktopInvokeContract[K]> {
  return ipcRenderer.invoke(channel, ...args) as ReturnType<DesktopInvokeContract[K]>;
}

function subscribe<K extends DesktopEventChannel>(
  channel: K,
  listener: (payload: DesktopEventPayloads[K]) => void,
): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: DesktopEventPayloads[K]): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const desktopBridge: DesktopBridge = {
  getState: () => invoke(IPC_INVOKE_CHANNELS.getState),
  openFile: (filePath, options) => invoke(IPC_INVOKE_CHANNELS.openFile, filePath, options),
  openFileDialog: () => invoke(IPC_INVOKE_CHANNELS.openFileDialog),
  createUntitled: (content) => invoke(IPC_INVOKE_CHANNELS.createUntitled, content),
  getBufferSnapshot: (uri) => invoke(IPC_INVOKE_CHANNELS.getBufferSnapshot, uri),
  applyRawChanges: (payload) => invoke(IPC_INVOKE_CHANNELS.applyRawChanges, payload),
  saveBuffer: (uri, options) => invoke(IPC_INVOKE_CHANNELS.saveBuffer, uri, options),
  undo: (uri) => invoke(IPC_INVOKE_CHANNELS.undo, uri),
  redo: (uri) => invoke(IPC_INVOKE_CHANNELS.redo, uri),
  resolveDiskConflict: (uri, resolution) =>
    invoke(IPC_INVOKE_CHANNELS.resolveDiskConflict, uri, resolution),
  updateSelection: (uri, selection) => invoke(IPC_INVOKE_CHANNELS.updateSelection, uri, selection),
  updateViewport: (snapshot) => invoke(IPC_INVOKE_CHANNELS.updateViewport, snapshot),
  onAuthorityEvent: (listener) => subscribe(IPC_EVENT_CHANNELS.authorityEvent, listener),
  onMenuAction: (listener) => subscribe(IPC_EVENT_CHANNELS.menuAction, listener),
  onAuthorityLost: (listener) => subscribe(IPC_EVENT_CHANNELS.authorityLost, listener),
};

contextBridge.exposeInMainWorld("iruddDesktop", desktopBridge);
