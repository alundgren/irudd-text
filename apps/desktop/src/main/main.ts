import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Menu, app, shell, type BrowserWindow } from "electron";
import {
  SHELL_EVENT_CHANNELS,
  type DefaultFilesOutcome,
  type MainShellEventName,
  type MenuAction,
  type ShellEventPayloads,
} from "../ipc.contract.ts";
import { showIconInDock, stayOutOfDock } from "./app-icon.ts";
import { buildApplicationMenuTemplate } from "./application-menu.ts";
import { startAuthorityHost, type AuthorityHost } from "./authority-host.ts";
import {
  APP_NAME,
  readInstallation,
  type Installation,
} from "./installation/installation-files.ts";
import {
  macBundleExecutablePath,
  macBundlePathOf,
  scheduleMacBundleRelaunch,
  type RelaunchTarget,
} from "./installation/relaunch.ts";
import { AppUpdates } from "./installation/updates.ts";
import { WINDOWS_APP_ID, WINDOWS_DEFAULT_FILES_URL } from "./installation/windows-installation.ts";
import { registerIpcHandlers, type RunningAuthority } from "./ipc-handlers.ts";
import { filePathsIn, launchDataFrom, openLaunchedFiles } from "./launched-files.ts";
import { chooseMacDefaultFiles, macAsksAboutFileTypes } from "./mac-default-files.ts";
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
const SHELL_URL = pathToFileURL(RENDERER_HTML_PATH).href;
const RUNTIME_PROFILE = resolveRuntimeProfile({ isPackaged: app.isPackaged, env: process.env });
const QUIT_SHUTDOWN_WAIT_MS = 2_000;
const FIRST_LAUNCH_ARGUMENT = app.isPackaged ? 1 : 2;
const FILE_ARGUMENTS =
  process.platform === "win32" ? process.argv.slice(FIRST_LAUNCH_ARGUMENT) : [];
const LAUNCH_DATA = launchDataFrom(FILE_ARGUMENTS, process.cwd());
const OWN_ARGUMENTS = process.argv.slice(1, FIRST_LAUNCH_ARGUMENT).map((arg) => path.resolve(arg));
const START_WITHOUT_FILES_AFTER_MS = 2_000;
const FOLDER_FROM_ENVIRONMENT = absolutePathFrom(process.env["IRUDD_OPEN_FOLDER"]);
const FILE_FROM_ENVIRONMENT = absolutePathFrom(process.env["IRUDD_OPEN_FILE"]);

let mainWindow: BrowserWindow | undefined;
let revealWindow: (() => void) | undefined;
let authorityStarting: Promise<AuthorityHost> | undefined;
let isWindowLoaded = false;
let authorityLostReason: string | undefined;
let problemBeforeLoad: string | undefined;
let appUpdates: AppUpdates | undefined;
let quitting = false;
const runningAuthority = Promise.withResolvers<RunningAuthority>();
let filesToStartWith: string[] | undefined = [...LAUNCH_DATA.filePaths];
const filesFromFinder: string[] = [];
let filesForNextStart: readonly string[] | undefined;

function sendToRenderer<EventName extends MainShellEventName>(
  eventName: EventName,
  payload: ShellEventPayloads[EventName],
): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(SHELL_EVENT_CHANNELS[eventName], payload);
  }
}

function unlockFolderAppWasStartedIn(): void {
  try {
    process.chdir(homedir());
  } catch {
    process.stderr.write("Could not leave the folder irudd-text was started in.\n");
  }
}

function reportProblem(problem: string): void {
  if (isWindowLoaded) {
    sendToRenderer("problem", problem);
  } else {
    problemBeforeLoad = problemBeforeLoad ? `${problemBeforeLoad} ${problem}` : problem;
  }
}

function absolutePathFrom(value: string | undefined): string | undefined {
  return value ? path.resolve(value) : undefined;
}

async function openFromEnvironment(host: AuthorityHost): Promise<void> {
  const reportFailure = (target: string) => (): void => {
    process.stderr.write(`Could not open: ${target}\n`);
  };
  if (FOLDER_FROM_ENVIRONMENT) {
    await host.client
      .call("openFolder", { path: FOLDER_FROM_ENVIRONMENT })
      .catch(reportFailure(FOLDER_FROM_ENVIRONMENT));
  }
  if (FILE_FROM_ENVIRONMENT) {
    await host.client
      .call("openFile", { path: FILE_FROM_ENVIRONMENT })
      .catch(reportFailure(FILE_FROM_ENVIRONMENT));
  }
}

function startAuthority(
  onMarkAvailabilityChange: (canSendMarks: boolean) => void,
): Promise<AuthorityHost> {
  return startAuthorityHost({
    daemonEntryPath: DAEMON_ENTRY,
    env: RUNTIME_PROFILE.authorityEnv,
    moveToTrash: (entryPath) => shell.trashItem(entryPath),
    onMarkAvailabilityChange,
    onUnexpectedExit: (code) => {
      const message = `Authority process exited unexpectedly (code ${code}).`;
      authorityLostReason = message;
      if (isWindowLoaded) {
        sendToRenderer("authorityLost", message);
      }
    },
  });
}

async function prepareAuthority(starting: Promise<AuthorityHost>): Promise<RunningAuthority> {
  const host = await starting;
  await openFromEnvironment(host);
  const filePaths = filesToStartWith ?? [];
  filesToStartWith = undefined;
  if (process.platform === "darwin") {
    await Promise.race([
      openLaunchedFiles(host.client, filePaths, reportProblem),
      wait(START_WITHOUT_FILES_AFTER_MS),
    ]);
  } else {
    await openLaunchedFiles(
      host.client,
      filePaths,
      reportProblem,
      AbortSignal.timeout(START_WITHOUT_FILES_AFTER_MS),
    );
  }
  return {
    host,
    pictures: new MarkPictures(host.endpoint.stateDir, () => mainWindow),
  };
}

async function finishShutdown(relaunchTarget?: RelaunchTarget): Promise<void> {
  if (filesFromFinder.length > 0) {
    openWhileRunning(filesFromFinder.splice(0));
  }
  const macBundlePath =
    relaunchTarget?.kind === "macBundle"
      ? relaunchTarget.bundlePath
      : filesForNextStart && app.isPackaged && macBundlePathOf(process.execPath);
  if (macBundlePath) {
    app.releaseSingleInstanceLock();
    try {
      await scheduleMacBundleRelaunch(macBundlePath, { filePaths: filesForNextStart });
      app.exit(0);
    } catch {
      app.relaunch({ execPath: macBundleExecutablePath(macBundlePath), args: [] });
      app.quit();
    }
    return;
  }
  if (relaunchTarget?.kind === "executable") {
    app.relaunch({
      execPath: relaunchTarget.executablePath,
      args: [...(filesForNextStart ?? [])],
    });
    app.quit();
    return;
  }
  if (filesForNextStart && process.platform === "win32") {
    app.relaunch({ args: [...OWN_ARGUMENTS, ...filesForNextStart] });
  }
  app.exit(0);
}

async function shutdownAndQuit(relaunchTarget?: RelaunchTarget): Promise<void> {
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
    await finishShutdown(relaunchTarget);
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

function canChooseDefaultFiles(installation: Installation | undefined): boolean {
  return (
    installation !== undefined &&
    (process.platform === "win32" || macAsksAboutFileTypes(process.getSystemVersion()))
  );
}

async function chooseDefaultFiles(): Promise<DefaultFilesOutcome> {
  if (process.platform === "win32") {
    await shell.openExternal(WINDOWS_DEFAULT_FILES_URL);
    return "asked";
  }
  return chooseMacDefaultFiles(APP_ROOT, process.execPath);
}

function openWhileRunning(filePaths: readonly string[]): void {
  if (filePaths.length === 0) {
    return;
  }
  if (quitting) {
    filesForNextStart = [...(filesForNextStart ?? []), ...filePaths];
    return;
  }
  void runningAuthority.promise.then(
    ({ host }) => openLaunchedFiles(host.client, filePaths, reportProblem),
    () => undefined,
  );
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  }
}

function openFromFinder(filePath: string): void {
  if (quitting) {
    openWhileRunning([filePath]);
  } else if (filesToStartWith) {
    filesToStartWith.push(filePath);
  } else {
    if (filesFromFinder.length === 0) {
      setImmediate(() => openWhileRunning(filesFromFinder.splice(0)));
    }
    filesFromFinder.push(filePath);
  }
}

async function boot(): Promise<void> {
  const headlessTest = process.env["IRUDD_HEADLESS_TEST"] === "1";
  if (headlessTest) {
    stayOutOfDock();
  }
  if (process.platform === "darwin") {
    await app.whenReady();
  }
  if (!headlessTest && !app.requestSingleInstanceLock({ filePaths: filesToStartWith ?? [] })) {
    app.quit();
    return;
  }
  app.on("second-instance", (_event, _args, _workingDirectory, launchData) => {
    openWhileRunning(filePathsIn(launchData));
  });

  await app.whenReady();
  let markMenus: MarkMenus | undefined;
  let lastCanSendMarks: boolean | undefined;
  authorityStarting = startAuthority((canSendMarks) => {
    lastCanSendMarks = canSendMarks;
    markMenus?.setShown(canSendMarks);
  });
  const authority = prepareAuthority(authorityStarting);
  authority.catch(() => undefined);
  runningAuthority.resolve(authority);
  installDefaultSessionPermissions(SHELL_URL);
  const previews = new PreviewFiles(async () => (await authority).host.client);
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
    updates,
    onRestartToUpdate: async () => {
      const relaunchTarget = await updates.activate();
      if (relaunchTarget) {
        await shutdownAndQuit(relaunchTarget);
      }
    },
    getMainWindow: () => mainWindow,
    revealWindow: () => revealWindow?.(),
    getAuthorityLostReason: () => authorityLostReason,
    canChooseDefaultFiles: canChooseDefaultFiles(installation),
    chooseDefaultFiles,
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
  mainWindow.webContents.on("did-finish-load", () => {
    isWindowLoaded = true;
    if (authorityLostReason !== undefined) {
      sendToRenderer("authorityLost", authorityLostReason);
    }
    if (problemBeforeLoad !== undefined) {
      sendToRenderer("problem", problemBeforeLoad);
      problemBeforeLoad = undefined;
    }
  });
  await networkBlocked;
  const windowLoaded = mainWindow.loadURL(SHELL_URL);
  const applicationMenu = Menu.buildFromTemplate(buildApplicationMenuTemplate(sendMenuAction));
  markMenus = new MarkMenus(applicationMenu);
  if (lastCanSendMarks !== undefined) {
    markMenus.setShown(lastCanSendMarks);
  }
  if (!headlessTest) {
    showIconInDock();
  }
  Menu.setApplicationMenu(applicationMenu);
  await Promise.all([authority, windowLoaded]);

  void updates
    .prune()
    .catch(() => {
      process.stderr.write("Could not remove old irudd-text builds.\n");
    })
    .then(() => updates.check());
}

if (process.platform === "win32") {
  unlockFolderAppWasStartedIn();
}
app.setName(RUNTIME_PROFILE.appName);
if (RUNTIME_PROFILE.userDataDir) {
  app.setPath("userData", RUNTIME_PROFILE.userDataDir);
}
if (process.platform === "win32") {
  app.setAppUserModelId(WINDOWS_APP_ID);
}

runningAuthority.promise.catch(() => undefined);
app.on("open-file", (event, filePath) => {
  event.preventDefault();
  openFromFinder(filePath);
});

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
