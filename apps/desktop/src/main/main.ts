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
import { buildApplicationMenuTemplate } from "./application-menu.ts";
import { startAuthorityHost, type AuthorityHost } from "./authority-host.ts";
import {
  APP_NAME,
  installedMcpLauncherPath,
  readInstallation,
  type Installation,
} from "./installation/installation-files.ts";
import { AppUpdates } from "./installation/updates.ts";
import { WINDOWS_APP_ID } from "./installation/windows-installation.ts";
import { registerIpcHandlers, type RunningAuthority } from "./ipc-handlers.ts";
import { MarkMenus } from "./mark-menus.ts";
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
import { openFilledOnceDrawn } from "./show-window.ts";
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
const QUIT_SHUTDOWN_WAIT_MS = 2_000;

let mainWindow: BrowserWindow | undefined;
let revealWindow: (() => void) | undefined;
let authorityStarting: Promise<AuthorityHost> | undefined;
let isWindowToldOfChanges = false;
let isWindowLoaded = false;
let pendingAuthorityLost: string | undefined;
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
  const tasks: Promise<unknown>[] = [];
  const folderPath = process.env["IRUDD_OPEN_FOLDER"];
  if (folderPath) {
    tasks.push(
      host.client.call("openFolder", { path: folderPath }).catch(reportFailure(folderPath)),
    );
  }
  const filePath = process.env["IRUDD_OPEN_FILE"];
  if (filePath) {
    tasks.push(host.client.call("openFile", { path: filePath }).catch(reportFailure(filePath)));
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

function startAuthority(
  onAuthorityEvent: (event: Parameters<MarkMenus["follow"]>[0]) => void,
): Promise<AuthorityHost> {
  return startAuthorityHost({
    daemonEntryPath: DAEMON_ENTRY,
    env: RUNTIME_PROFILE.authorityEnv,
    moveToTrash: (entryPath) => shell.trashItem(entryPath),
    onEvent: (event) => {
      onAuthorityEvent(event);
      if (isWindowToldOfChanges) {
        sendToRenderer("authorityEvent", event);
      }
    },
    onUnexpectedExit: (code) => {
      const message = `Authority process exited unexpectedly (code ${code}).`;
      if (isWindowLoaded) {
        sendToRenderer("authorityLost", message);
      } else {
        pendingAuthorityLost = message;
      }
    },
  });
}

async function prepareAuthority(starting: Promise<AuthorityHost>): Promise<RunningAuthority> {
  const host = await starting;
  await openFromEnvironment(host);
  isWindowToldOfChanges = true;
  return {
    host,
    pictures: new MarkPictures(host.endpoint.stateDir, () => mainWindow),
  };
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
  const starting = authorityStarting;
  authorityStarting = undefined;
  const updates = appUpdates;
  appUpdates = undefined;
  const shutdownAuthority = starting?.then((host) => host.shutdown()).catch(() => undefined);
  const boundedShutdown = shutdownAuthority
    ? Promise.race([
        shutdownAuthority,
        new Promise<void>((resolve) => setTimeout(resolve, QUIT_SHUTDOWN_WAIT_MS)),
      ])
    : undefined;
  try {
    await Promise.all([updates?.cancel().catch(() => undefined), boundedShutdown]);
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
  let markMenus: MarkMenus | undefined;
  let lastPresenceEvent: Parameters<MarkMenus["follow"]>[0] | undefined;
  let previews: PreviewFiles | undefined;
  authorityStarting = startAuthority((event) => {
    if (event.kind === "agent_presence") {
      lastPresenceEvent = event;
    }
    markMenus?.follow(event);
    previews?.follow(event);
  });
  const authority = prepareAuthority(authorityStarting);
  authority.catch(() => undefined);
  installDefaultSessionPermissions(SHELL_URL);
  previews = new PreviewFiles(async () => (await authority).host.client);
  previews.install();

  const networkBlocked = sendRequestsNowhere();
  const installation = await readManagedInstallation(headlessTest);
  const updates = new AppUpdates(
    installation,
    path.join(APP_ROOT, process.platform === "win32" ? "install.ps1" : "install.sh"),
    (status) => {
      sendToRenderer("updateStatus", status);
    },
  );
  appUpdates = updates;

  registerIpcHandlers({
    authority,
    previews,
    agentSetup: buildAgentSetup(installation, RUNTIME_PROFILE.authorityEnv),
    updates,
    onRestartToUpdate: async () => {
      const executable = await updates.activate();
      await shutdownAndQuit(executable);
    },
    getMainWindow: () => mainWindow,
    revealWindow: () => revealWindow?.(),
    assertShellSender: createShellSenderGuard({
      shellUrl: SHELL_URL,
      getMainWindow: () => mainWindow,
    }),
  });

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
  if (!headlessTest) {
    revealWindow = openFilledOnceDrawn(mainWindow);
  }
  const sendMenuAction = (action: MenuAction): void => {
    sendToRenderer("menuAction", action);
  };
  installTextMenu(mainWindow, () => markMenus?.areShown ?? false, sendMenuAction);
  runShortcutsPressedInPreviews(mainWindow, sendMenuAction);
  keepCallsOffTheNetwork(mainWindow.webContents);
  await networkBlocked;
  const windowLoaded = mainWindow.loadURL(SHELL_URL).then(() => {
    isWindowLoaded = true;
    if (pendingAuthorityLost !== undefined) {
      sendToRenderer("authorityLost", pendingAuthorityLost);
      pendingAuthorityLost = undefined;
    }
  });
  const applicationMenu = Menu.buildFromTemplate(buildApplicationMenuTemplate(sendMenuAction));
  markMenus = new MarkMenus(applicationMenu);
  if (lastPresenceEvent !== undefined) {
    markMenus.follow(lastPresenceEvent);
  }
  showIconInDock();
  Menu.setApplicationMenu(applicationMenu);
  await Promise.all([authority, windowLoaded]);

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
  if (quitting || (!authorityStarting && !appUpdates)) {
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
  if (quitting) {
    return;
  }
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  app.exit(1);
});
