import type { AuthorityParams } from "@irudd-text/authority";
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import type { AuthorityHost } from "./authority-host.ts";
import {
  FORWARDED_AUTHORITY_CHANNEL_PREFIX,
  FORWARDED_AUTHORITY_METHODS,
  SHELL_CALL_CHANNELS,
  type ShellCalls,
} from "../ipc.contract.ts";

export interface RegisterIpcHandlersOptions {
  readonly host: AuthorityHost;
  readonly getMainWindow: () => BrowserWindow | undefined;
  readonly assertShellSender: (event: IpcMainInvokeEvent) => void;
}

export function registerIpcHandlers(options: RegisterIpcHandlersOptions): void {
  const { host, getMainWindow, assertShellSender } = options;
  const handleFromShell = (channel: string, respond: (args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      assertShellSender(event);
      return respond(args);
    });
  };

  for (const method of FORWARDED_AUTHORITY_METHODS) {
    handleFromShell(`${FORWARDED_AUTHORITY_CHANNEL_PREFIX}${method}`, ([params]) =>
      host.client.call(method, params as AuthorityParams<typeof method>),
    );
  }

  const shellCalls: ShellCalls = {
    openFileDialog: async () => {
      const windowRef = getMainWindow();
      const dialogResult = windowRef
        ? await dialog.showOpenDialog(windowRef, { properties: ["openFile"] })
        : await dialog.showOpenDialog({ properties: ["openFile"] });
      const selected = dialogResult.filePaths[0];
      if (dialogResult.canceled || !selected) {
        return null;
      }
      return host.client.call("openFile", { path: selected });
    },
  };
  for (const [method, channel] of Object.entries(SHELL_CALL_CHANNELS)) {
    handleFromShell(channel, (args): unknown =>
      Reflect.apply(shellCalls[method as keyof ShellCalls], shellCalls, args),
    );
  }
}
