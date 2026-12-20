import path from "node:path";
import { pathToFileURL } from "node:url";
import { Menu, app, type BrowserWindow } from "electron";
import {
  IPC_EVENT_CHANNELS,
  type DesktopEventChannel,
  type DesktopEventPayloads,
} from "../ipc.contract.ts";
import { startAuthorityHost, type AuthorityHost } from "./authority-host.ts";
import { registerIpcHandlers } from "./ipc-handlers.ts";
import { buildApplicationMenuTemplate } from "./application-menu.ts";
import {
  createLockedMainWindow,
  createShellSenderGuard,
  installDefaultSessionPermissions,
} from "./window-security.ts";

const APP_ROOT = path.resolve(import.meta.dirname, "../..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const DAEMON_ENTRY = path.join(REPO_ROOT, "packages/authority/src/bin/authority-daemon.ts");
const PRELOAD_PATH = path.join(APP_ROOT, "dist/preload/preload.cjs");
const RENDERER_HTML_PATH = path.join(APP_ROOT, "dist/renderer/index.html");
const SHELL_URL = pathToFileURL(RENDERER_HTML_PATH).href;

let mainWindow: BrowserWindow | undefined;
let authorityHost: AuthorityHost | undefined;
let quitting = false;

function sendToRenderer<K extends DesktopEventChannel>(
  channel: K,
  payload: DesktopEventPayloads[K],
): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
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
  installDefaultSessionPermissions();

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
  registerIpcHandlers({
    host,
    getMainWindow: () => mainWindow,
    assertShellSender: createShellSenderGuard({
      shellUrl: SHELL_URL,
      getMainWindow: () => mainWindow,
    }),
  });
  const menuTemplate = buildApplicationMenuTemplate((action) => {
    sendToRenderer(IPC_EVENT_CHANNELS.menuAction, action);
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));

  mainWindow = createLockedMainWindow({
    preloadPath: PRELOAD_PATH,
    shellUrl: SHELL_URL,
    headlessTest,
    onClosed: () => {
      mainWindow = undefined;
    },
  });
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
