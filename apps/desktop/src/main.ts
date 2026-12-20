import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  ipcMain,
  session,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from "electron";
import {
  IPC_EVENT_CHANNELS,
  IPC_INVOKE_CHANNELS,
  type DesktopEventChannel,
  type DesktopEventPayloads,
  type DesktopInvokeChannel,
  type DesktopInvokeContract,
  type MenuAction,
} from "./ipc-contract.ts";
import { startAuthorityHost, type AuthorityHost } from "./authority-host.ts";

const APP_ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const DAEMON_ENTRY = path.join(REPO_ROOT, "packages/authority/src/bin/authority-daemon.ts");
const PRELOAD_PATH = path.join(APP_ROOT, "dist/preload/preload.cjs");
const RENDERER_HTML_PATH = path.join(APP_ROOT, "dist/renderer/index.html");
const SHELL_URL = pathToFileURL(RENDERER_HTML_PATH).href;

let mainWindow: BrowserWindow | undefined;
let authorityHost: AuthorityHost | undefined;
let quitting = false;

function assertShellSender(event: IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url;
  const mainFrame = mainWindow?.webContents.mainFrame;
  if (senderUrl !== SHELL_URL || (mainFrame && event.senderFrame !== mainFrame)) {
    throw new Error(`Rejected IPC from unexpected frame: ${senderUrl ?? "unknown"}`);
  }
}

function sendToRenderer<K extends DesktopEventChannel>(
  channel: K,
  payload: DesktopEventPayloads[K],
): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function registerIpcHandlers(host: AuthorityHost): void {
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
  handle(IPC_INVOKE_CHANNELS.openFile, (filePath, options) =>
    host.client.openFile(filePath, options),
  );
  handle(IPC_INVOKE_CHANNELS.openFileDialog, async () => {
    const windowRef = mainWindow;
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
  handle(IPC_INVOKE_CHANNELS.saveBuffer, (uri, options) => host.client.saveBuffer(uri, options));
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

function sendMenuAction(action: MenuAction): void {
  sendToRenderer(IPC_EVENT_CHANNELS.menuAction, action);
}

function installMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    {
      label: "File",
      submenu: [
        { label: "New", accelerator: "CmdOrCtrl+N", click: () => sendMenuAction("new") },
        { label: "Open...", accelerator: "CmdOrCtrl+O", click: () => sendMenuAction("open") },
        { label: "Save", accelerator: "CmdOrCtrl+S", click: () => sendMenuAction("save") },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { label: "Undo", accelerator: "CmdOrCtrl+Z", click: () => sendMenuAction("undo") },
        { label: "Redo", accelerator: "CmdOrCtrl+Shift+Z", click: () => sendMenuAction("redo") },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        {
          label: "Select All",
          accelerator: "CmdOrCtrl+A",
          click: () => sendMenuAction("selectAll"),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow(): BrowserWindow {
  const headlessTest = process.env["IRUDD_HEADLESS_TEST"] === "1";
  const win = new BrowserWindow({
    width: 1_100,
    height: 760,
    show: !headlessTest,
    paintWhenInitiallyHidden: headlessTest,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !headlessTest,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (targetUrl !== SHELL_URL) {
      event.preventDefault();
    }
  });
  win.webContents.on("will-redirect", (event, targetUrl) => {
    if (targetUrl !== SHELL_URL) {
      event.preventDefault();
    }
  });
  win.on("closed", () => {
    mainWindow = undefined;
  });

  return win;
}

async function openInitialBuffer(host: AuthorityHost): Promise<void> {
  const initialFile = process.env["IRUDD_OPEN_FILE"];
  if (initialFile) {
    try {
      await host.client.openFile(initialFile);
      return;
    } catch {
      process.stderr.write(`Could not open initial file: ${initialFile}\n`);
    }
  }
  const existingState = await host.client.getEditorState();
  if (existingState.buffers.length === 0) {
    await host.client.createUntitled("");
  }
}

async function boot(): Promise<void> {
  const headlessTest = process.env["IRUDD_HEADLESS_TEST"] === "1";
  if (!headlessTest && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  await app.whenReady();
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });

  const host = await startAuthorityHost({
    daemonEntryPath: DAEMON_ENTRY,
    env: {
      ...process.env,
      IRUDD_PROFILE: process.env["IRUDD_PROFILE"],
      IRUDD_STATE_DIR: process.env["IRUDD_STATE_DIR"],
      IRUDD_SOCKET_PATH: process.env["IRUDD_SOCKET_PATH"],
      IRUDD_SECRET_PATH: process.env["IRUDD_SECRET_PATH"],
    },
    onEvent: (event) => {
      sendToRenderer(IPC_EVENT_CHANNELS.authorityEvent, event);
    },
    onUnexpectedExit: (code) => {
      sendToRenderer(
        IPC_EVENT_CHANNELS.authorityLost,
        `Authority process exited unexpectedly (code ${code}).`,
      );
    },
  });
  authorityHost = host;

  await openInitialBuffer(host);
  registerIpcHandlers(host);
  installMenu();

  mainWindow = createMainWindow();
  await mainWindow.loadURL(SHELL_URL);
}

app.on("before-quit", (event) => {
  if (quitting || !authorityHost) {
    return;
  }
  event.preventDefault();
  quitting = true;
  const host = authorityHost;
  authorityHost = undefined;
  void host.shutdown().finally(() => {
    app.exit(0);
  });
});

app.on("window-all-closed", () => {
  app.quit();
});

void boot().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  app.exit(1);
});
