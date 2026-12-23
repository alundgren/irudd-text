import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Menu, app, shell, type BrowserWindow } from "electron";
import {
  SHELL_EVENT_CHANNELS,
  type MenuAction,
  type ShellEventName,
  type ShellEventPayloads,
} from "../ipc.contract.ts";
import { startAuthorityHost, type AuthorityHost } from "./authority-host.ts";
import { registerIpcHandlers } from "./ipc-handlers.ts";
import { describeAgentSetup } from "./agent-setup.ts";
import { showIconInDock } from "./app-icon.ts";
import { buildApplicationMenuTemplate } from "./application-menu.ts";
import { MarkPictures } from "./mark-pictures.ts";
import {
  keepCallsOffTheNetwork,
  refuseToResolveHostNames,
  sendRequestsNowhere,
} from "./no-network.ts";
import { PreviewFiles, registerPreviewScheme } from "./preview-protocol.ts";
import { runShortcutsPressedInPreviews } from "./preview-shortcuts.ts";
import { TextMenu } from "./text-menu.ts";
import {
  createLockedMainWindow,
  createShellSenderGuard,
  installDefaultSessionPermissions,
} from "./window-security.ts";

const APP_ROOT = path.resolve(import.meta.dirname, "../..");
const DAEMON_ENTRY = fileURLToPath(import.meta.resolve("@irudd-text/authority/daemon"));
const PRELOAD_PATH = path.join(APP_ROOT, "dist/preload/preload.cjs");
const RENDERER_HTML_PATH = path.join(APP_ROOT, "dist/renderer/index.html");
const AGENT_SHIM_PATH = path.resolve(APP_ROOT, "../../packages/mcp-bridge/src/bin/mcp-shim.ts");
const SHELL_URL = pathToFileURL(RENDERER_HTML_PATH).href;

let mainWindow: BrowserWindow | undefined;
let authorityHost: AuthorityHost | undefined;
let quitting = false;

function sendToRenderer<EventName extends ShellEventName>(
  eventName: EventName,
  payload: ShellEventPayloads[EventName],
): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(SHELL_EVENT_CHANNELS[eventName], payload);
  }
}

async function openFolderFromEnvironment(host: AuthorityHost, folderPath: string): Promise<void> {
  const { folderId } = await host.client.call("openFolder", { path: folderPath });
  const strip = await host.client.call("loadStrip", { folderId });
  await host.client.call("saveStrip", strip ?? { folderId, sheets: [], drafts: [] });
}

async function openFromEnvironment(host: AuthorityHost): Promise<void> {
  const reportFailure = (target: string) => (): void => {
    process.stderr.write(`Could not open: ${target}\n`);
  };
  const folderPath = process.env["IRUDD_OPEN_FOLDER"];
  if (folderPath) {
    await openFolderFromEnvironment(host, folderPath).catch(reportFailure(folderPath));
  }
  const filePath = process.env["IRUDD_OPEN_FILE"];
  if (filePath) {
    await host.client.call("openFile", { path: filePath }).catch(reportFailure(filePath));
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
  installDefaultSessionPermissions(SHELL_URL);
  await sendRequestsNowhere();
  showIconInDock();

  const sendMenuAction = (action: MenuAction): void => {
    sendToRenderer("menuAction", action);
  };
  const textMenu = new TextMenu(sendMenuAction);
  const host = await startAuthorityHost({
    daemonEntryPath: DAEMON_ENTRY,
    env: process.env,
    moveToTrash: (entryPath) => shell.trashItem(entryPath),
    onEvent: (event) => {
      textMenu.follow(event);
      sendToRenderer("authorityEvent", event);
    },
    onUnexpectedExit: (code) => {
      sendToRenderer("authorityLost", `Authority process exited unexpectedly (code ${code}).`);
    },
  });
  authorityHost = host;

  await openFromEnvironment(host);
  const previews = new PreviewFiles(host);
  previews.install();
  registerIpcHandlers({
    host,
    previews,
    pictures: new MarkPictures(host.endpoint.stateDir, () => mainWindow),
    agentSetup: describeAgentSetup({ shimPath: AGENT_SHIM_PATH, env: process.env }),
    getMainWindow: () => mainWindow,
    assertShellSender: createShellSenderGuard({
      shellUrl: SHELL_URL,
      getMainWindow: () => mainWindow,
    }),
  });
  const menuTemplate = buildApplicationMenuTemplate(sendMenuAction);
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));

  mainWindow = createLockedMainWindow({
    preloadPath: PRELOAD_PATH,
    shellUrl: SHELL_URL,
    headlessTest,
    onClosed: () => {
      mainWindow = undefined;
    },
  });
  textMenu.install(mainWindow);
  runShortcutsPressedInPreviews(mainWindow, sendMenuAction);
  keepCallsOffTheNetwork(mainWindow.webContents);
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

registerPreviewScheme();
refuseToResolveHostNames();
void boot().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  app.exit(1);
});
