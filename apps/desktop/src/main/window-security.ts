import { BrowserWindow, session, type IpcMainInvokeEvent } from "electron";

export interface LockedMainWindowOptions {
  readonly preloadPath: string;
  readonly shellUrl: string;
  readonly headlessTest: boolean;
  readonly onClosed: () => void;
}

export function installDefaultSessionPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
}

export function createShellSenderGuard(options: {
  readonly shellUrl: string;
  readonly getMainWindow: () => BrowserWindow | undefined;
}): (event: IpcMainInvokeEvent) => void {
  return (event) => {
    const senderUrl = event.senderFrame?.url;
    const mainFrame = options.getMainWindow()?.webContents.mainFrame;
    if (senderUrl !== options.shellUrl || (mainFrame && event.senderFrame !== mainFrame)) {
      throw new Error(`Rejected IPC from unexpected frame: ${senderUrl ?? "unknown"}`);
    }
  };
}

export function createLockedMainWindow(options: LockedMainWindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: 1_100,
    height: 760,
    show: !options.headlessTest,
    paintWhenInitiallyHidden: options.headlessTest,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !options.headlessTest,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (targetUrl !== options.shellUrl) {
      event.preventDefault();
    }
  });
  win.webContents.on("will-redirect", (event, targetUrl) => {
    if (targetUrl !== options.shellUrl) {
      event.preventDefault();
    }
  });
  win.on("closed", options.onClosed);

  return win;
}
