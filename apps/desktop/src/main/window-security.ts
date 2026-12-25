import { BrowserWindow, type IpcMainInvokeEvent, type Session } from "electron";
import { PREVIEW_SCHEME } from "../ipc.contract.ts";
import { WINDOW_ICON_PATH } from "./app-icon.ts";
import { isAllowedInWindow } from "./shell-permissions.ts";

const TOP_BAR_HEIGHT = 46;
const MAC_WINDOW_BUTTONS = { x: 16, y: 16 };
const TOP_BAR_COLOR = "#202b35";
const TOP_BAR_BUTTON_COLOR = "#eef1f3";

export const STARTING_WINDOW_SIZE = { width: 1_440, height: 900 };

export interface LockedWindowOptions {
  readonly preloadPath: string;
  readonly shellUrl: string;
  readonly size: { readonly width: number; readonly height: number };
  readonly isHidden: boolean;
  readonly session: Session;
  readonly onClosed: () => void;
}

export function allowOnlyWhatTheWindowNeeds(session: Session, shellUrl: string): void {
  session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    callback(isAllowedInWindow(permission, details, shellUrl));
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

export function createLockedWindow(options: LockedWindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: options.size.width,
    height: options.size.height,
    minWidth: 480,
    minHeight: 360,
    ...(process.platform === "win32" ? { icon: WINDOW_ICON_PATH } : {}),
    backgroundColor: TOP_BAR_COLOR,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    trafficLightPosition: MAC_WINDOW_BUTTONS,
    titleBarOverlay: {
      color: TOP_BAR_COLOR,
      symbolColor: TOP_BAR_BUTTON_COLOR,
      height: TOP_BAR_HEIGHT,
    },
    autoHideMenuBar: true,
    show: !options.isHidden,
    paintWhenInitiallyHidden: options.isHidden,
    webPreferences: {
      preload: options.preloadPath,
      session: options.session,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: options.isHidden,
    },
  });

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

  return win;
}
