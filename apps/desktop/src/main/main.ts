import path from "node:path";
import { pathToFileURL } from "node:url";
import { Menu, app, shell, type BrowserWindow } from "electron";
import {
  SHELL_EVENT_CHANNELS,
  type AgentSetup,
  type MenuAction,
  type ShellEventName,
  type ShellEventPayloads,
} from "../ipc.contract.ts";
import { describeAgentSetup } from "./agent-setup.ts";
import { showIconInDock } from "./app-icon.ts";
import { buildApplicationMenuTemplate, showMarkItems } from "./application-menu.ts";
import { startAuthorityHost, type AuthorityHost } from "./authority-host.ts";
import {
  APP_NAME,
  installedMcpLauncherPath,
  readInstallation,
  type Installation,
} from "./installation/installation-files.ts";
import { AppUpdates } from "./installation/updates.ts";
import { WINDOWS_APP_ID } from "./installation/windows-installation.ts";
import { registerIpcHandlers } from "./ipc-handlers.ts";
import { MarkPictures } from "./mark-pictures.ts";
import {
  keepCallsOffTheNetwork,
  refuseToResolveHostNames,
  sendRequestsNowhere,
} from "./no-network.ts";
import { PreviewFiles, registerPreviewScheme } from "./preview-protocol.ts";
import { runShortcutsPressedInPreviews } from "./preview-shortcuts.ts";
import { resolveRuntimeProfile } from "./runtime-profile.ts";
import { installTextMenu } from "./text-menu.ts";
import {
  createLockedMainWindow,
  createShellSenderGuard,
  installDefaultSessionPermissions,
} from "./window-security.ts";

const APP_ROOT = app.isPackaged ? app.getAppPath() : path.resolve(import.meta.dirname, "../..");
const DAEMON_ENTRY = path.join(APP_ROOT, "dist/daemon/authority-daemon.mjs");
const PRELOAD_PATH = path.join(APP_ROOT, "dist/preload/preload.cjs");
const RENDERER_HTML_PATH = path.join(APP_ROOT, "dist/renderer/index.html");
const PACKAGED_SHIM_PATH = path.join(APP_ROOT, "dist/mcp/mcp-shim.mjs");
const DEV_SHIM_PATH = path.resolve(APP_ROOT, "../../packages/mcp-bridge/src/bin/mcp-shim.ts");
const SHELL_URL = pathToFileURL(RENDERER_HTML_PATH).href;
const RUNTIME_PROFILE = resolveRuntimeProfile({ isPackaged: app.isPackaged, env: process.env });

let mainWindow: BrowserWindow | undefined;
let authorityHost: AuthorityHost | undefined;
let appUpdates: AppUpdates | undefined;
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
  const reportFailure = (target: string) => (): void => {
    process.stderr.write(`Could not open: ${target}\n`);
  };
  const folderPath = process.env["IRUDD_OPEN_FOLDER"];
  if (folderPath) {
    await host.client.call("openFolder", { path: folderPath }).catch(reportFailure(folderPath));
  }
  const filePath = process.env["IRUDD_OPEN_FILE"];
  if (filePath) {
    await host.client.call("openFile", { path: filePath }).catch(reportFailure(filePath));
  }
}

function buildAgentSetup(
  installation: Installation | undefined,
  env: Readonly<Record<string, string | undefined>>,
): AgentSetup {
  if (installation) {
    return describeAgentSetup({
      launcherPath: installedMcpLauncherPath(installation),
      env,
    });
  }
  if (app.isPackaged) {
    return describeAgentSetup({
      shimPath: PACKAGED_SHIM_PATH,
      nodeExecutable: process.execPath,
      env,
    });
  }
  return describeAgentSetup({ shimPath: DEV_SHIM_PATH, env });
}

async function shutdownAndQuit(relaunchExecutable?: string): Promise<void> {
  if (quitting) {
    return;
  }
  quitting = true;
  const host = authorityHost;
  authorityHost = undefined;
  const updates = appUpdates;
  appUpdates = undefined;
  try {
    await Promise.all([
      updates?.cancel().catch(() => undefined),
      host?.shutdown().catch(() => undefined),
    ]);
  } finally {
    if (relaunchExecutable) {
      app.relaunch({ execPath: relaunchExecutable, args: [] });
      app.quit();
    } else {
      app.exit(0);
    }
  }
}

async function readManagedInstallation(headlessTest: boolean): Promise<Installation | undefined> {
  if (
    headlessTest ||
    !app.isPackaged ||
    (process.platform !== "darwin" && process.platform !== "win32")
  ) {
    return undefined;
  }
  return readInstallation(APP_ROOT).catch(() => undefined);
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

  const installation = await readManagedInstallation(headlessTest);
  const updates = new AppUpdates(
    installation,
    path.join(APP_ROOT, process.platform === "win32" ? "install.ps1" : "install.sh"),
    (status) => {
      sendToRenderer("updateStatus", status);
    },
  );
  appUpdates = updates;

  const sendMenuAction = (action: MenuAction): void => {
    sendToRenderer("menuAction", action);
  };
  const applicationMenu = Menu.buildFromTemplate(buildApplicationMenuTemplate(sendMenuAction));
  let canMark = false;
  const host = await startAuthorityHost({
    daemonEntryPath: DAEMON_ENTRY,
    env: RUNTIME_PROFILE.authorityEnv,
    moveToTrash: (entryPath) => shell.trashItem(entryPath),
    onEvent: (event) => {
      if (event.kind === "agent_presence") {
        canMark = event.presence.agents.some((agent) => agent.takesMarks);
        showMarkItems(applicationMenu, canMark);
      }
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
    agentSetup: buildAgentSetup(installation, RUNTIME_PROFILE.authorityEnv),
    updates,
    onRestartToUpdate: async () => {
      const executable = await updates.activate();
      await shutdownAndQuit(executable);
    },
    getMainWindow: () => mainWindow,
    assertShellSender: createShellSenderGuard({
      shellUrl: SHELL_URL,
      getMainWindow: () => mainWindow,
    }),
  });
  Menu.setApplicationMenu(applicationMenu);

  mainWindow = createLockedMainWindow({
    preloadPath: PRELOAD_PATH,
    shellUrl: SHELL_URL,
    headlessTest,
    windowsLauncherPath:
      installation?.platform === "win32"
        ? path.join(installation.root, `${APP_NAME}.exe`)
        : undefined,
    onClosed: () => {
      mainWindow = undefined;
    },
  });
  installTextMenu(mainWindow, () => canMark, sendMenuAction);
  runShortcutsPressedInPreviews(mainWindow, sendMenuAction);
  keepCallsOffTheNetwork(mainWindow.webContents);
  await mainWindow.loadURL(SHELL_URL);

  void updates
    .prune()
    .catch(() => {
      process.stderr.write("Could not remove old irudd-text builds.\n");
    })
    .then(() => updates.check());
}

app.setName(RUNTIME_PROFILE.appName);
if (RUNTIME_PROFILE.userDataDir) {
  app.setPath("userData", RUNTIME_PROFILE.userDataDir);
}
if (process.platform === "win32") {
  app.setAppUserModelId(WINDOWS_APP_ID);
}

app.on("before-quit", (event) => {
  if (quitting || (!authorityHost && !appUpdates)) {
    return;
  }
  event.preventDefault();
  void shutdownAndQuit();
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
