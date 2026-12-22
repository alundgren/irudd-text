import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Menu, app, type BrowserWindow } from "electron";
import {
  SHELL_EVENT_CHANNELS,
  type ShellEventName,
  type ShellEventPayloads,
} from "../ipc.contract.ts";
import { startAuthorityHost, type AuthorityHost } from "./authority-host.ts";
import { registerIpcHandlers } from "./ipc-handlers.ts";
import { describeAgentSetup } from "./agent-setup.ts";
import { buildApplicationMenuTemplate } from "./application-menu.ts";
import { MarkPictures } from "./mark-pictures.ts";
import { PreviewFiles, registerPreviewScheme } from "./preview-protocol.ts";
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

async function openFromEnvironment(host: AuthorityHost): Promise<void> {
  const targets = [
    ["openFolder", process.env["IRUDD_OPEN_FOLDER"]],
    ["openFile", process.env["IRUDD_OPEN_FILE"]],
  ] as const;
  for (const [method, target] of targets) {
    if (target) {
      await host.client.call(method, { path: target }).catch(() => {
        process.stderr.write(`Could not open: ${target}\n`);
      });
    }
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
    env: process.env,
    onEvent: (event) => {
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
  const menuTemplate = buildApplicationMenuTemplate((action) => {
    sendToRenderer("menuAction", action);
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

registerPreviewScheme();
void boot().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  app.exit(1);
});
