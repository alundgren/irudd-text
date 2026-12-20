import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import type { AuthorityHost } from "./authority-host.ts";
import {
  IPC_INVOKE_CHANNELS,
  type DesktopInvokeChannel,
  type DesktopInvokeContract,
} from "../ipc.contract.ts";

export interface RegisterIpcHandlersOptions {
  readonly host: AuthorityHost;
  readonly getMainWindow: () => BrowserWindow | undefined;
  readonly assertShellSender: (event: IpcMainInvokeEvent) => void;
}

export function registerIpcHandlers(options: RegisterIpcHandlersOptions): void {
  const { host, getMainWindow, assertShellSender } = options;
  const handle = <K extends DesktopInvokeChannel>(
    channel: K,
    fn: DesktopInvokeContract[K],
  ): void => {
    ipcMain.handle(channel, (event, ...args) => {
      assertShellSender(event);
      return (fn as (...params: unknown[]) => unknown)(...args);
    });
  };

  handle(IPC_INVOKE_CHANNELS.getState, () => host.client.getEditorState());
  handle(IPC_INVOKE_CHANNELS.openFile, (filePath, openOptions) =>
    host.client.openFile(filePath, openOptions),
  );
  handle(IPC_INVOKE_CHANNELS.openFileDialog, async () => {
    const windowRef = getMainWindow();
    const dialogResult = windowRef
      ? await dialog.showOpenDialog(windowRef, { properties: ["openFile"] })
      : await dialog.showOpenDialog({ properties: ["openFile"] });
    const selected = dialogResult.filePaths[0];
    if (dialogResult.canceled || !selected) {
      return null;
    }
    return host.client.openFile(selected);
  });
  handle(IPC_INVOKE_CHANNELS.createUntitled, (content) => host.client.createUntitled(content));
  handle(IPC_INVOKE_CHANNELS.getBufferSnapshot, (uri) => host.client.getBufferSnapshot(uri));
  handle(IPC_INVOKE_CHANNELS.applyRawChanges, (payload) => host.client.applyRawChanges(payload));
  handle(IPC_INVOKE_CHANNELS.saveBuffer, (uri, saveOptions) =>
    host.client.saveBuffer(uri, saveOptions),
  );
  handle(IPC_INVOKE_CHANNELS.undo, (uri) => host.client.undo(uri));
  handle(IPC_INVOKE_CHANNELS.redo, (uri) => host.client.redo(uri));
  handle(IPC_INVOKE_CHANNELS.resolveDiskConflict, (uri, resolution) =>
    host.client.resolveDiskConflict(uri, resolution),
  );
  handle(IPC_INVOKE_CHANNELS.updateSelection, (uri, selection) =>
    host.client.updateSelection(uri, selection),
  );
  handle(IPC_INVOKE_CHANNELS.updateViewport, (snapshot) => host.client.updateViewport(snapshot));
}
