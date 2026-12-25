import { BrowserWindow, session, type IpcMainInvokeEvent } from "electron";
import { PREVIEW_SCHEME } from "../ipc.contract.ts";
import { windowIconPath } from "./app-icon.ts";
import { APP_NAME } from "./installation/installation-files.ts";
import { WINDOWS_APP_ID } from "./installation/windows-installation.ts";
import { isAllowedInWindow } from "./shell-permissions.ts";

const TOP_BAR_HEIGHT = 46;
const MAC_WINDOW_BUTTONS = { x: 16, y: 16 };
const TOP_BAR_COLOR = "#202b35";
const TOP_BAR_BUTTON_COLOR = "#eef1f3";

export interface LockedMainWindowOptions {
  readonly preloadPath: string;
  readonly shellUrl: string;
  readonly headlessTest: boolean;
  readonly windowsLauncherPath?: string | undefined;
  readonly onClosed: () => void;
}

export function installDefaultSessionPermissions(shellUrl: string): void {
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, permission, callback, details) => {
      callback(isAllowedInWindow(permission, details, shellUrl));
    },
  );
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
    width: 1_440,
    height: 900,
    minWidth: 480,
    minHeight: 360,
    ...(process.platform === "win32" ? { icon: windowIconPath() } : {}),
    backgroundColor: TOP_BAR_COLOR,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    trafficLightPosition: MAC_WINDOW_BUTTONS,
    titleBarOverlay: {
      color: TOP_BAR_COLOR,
      symbolColor: TOP_BAR_BUTTON_COLOR,
      height: TOP_BAR_HEIGHT,
    },
    autoHideMenuBar: true,
    show: false,
    paintWhenInitiallyHidden: options.headlessTest,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: options.headlessTest,
    },
  });

  if (process.platform === "win32" && options.windowsLauncherPath) {
    win.setAppDetails({
      appId: WINDOWS_APP_ID,
      appIconPath: options.windowsLauncherPath,
      relaunchCommand: `"${options.windowsLauncherPath}"`,
      relaunchDisplayName: APP_NAME,
    });
  }

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (targetUrl !== options.shellUrl) {
      event.preventDefault();
    }
  });
  win.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !event.url.startsWith(`${PREVIEW_SCHEME}:`)) {
      event.preventDefault();
    }
  });
  win.webContents.on("will-redirect", (event, targetUrl) => {
    if (targetUrl !== options.shellUrl) {
      event.preventDefault();
    }
  });
  win.on("closed", options.onClosed);

  if (!options.headlessTest) {
    win.maximize();
    win.show();
  }

  return win;
}
