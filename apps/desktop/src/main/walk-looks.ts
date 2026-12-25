import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AuthorityEvent, LooksAtWalk, WalkToLookAt } from "@irudd-text/authority";
import { session, type BrowserWindow, type Session } from "electron";
import { SHELL_EVENT_CHANNELS, type AgentSetup } from "../ipc.contract.ts";
import { startAuthorityHost, type AuthorityHost } from "./authority-host.ts";
import { registerIpcHandlers } from "./ipc-handlers.ts";
import { MarkPictures } from "./mark-pictures.ts";
import { keepCallsOffTheNetwork, sendRequestsNowhere } from "./no-network.ts";
import { PreviewFiles } from "./preview-protocol.ts";
import {
  allowOnlyWhatTheWindowNeeds,
  createLockedWindow,
  createShellSenderGuard,
} from "./window-security.ts";

const SESSION_NAME = "walk-looks";
const LONGEST_START_MS = 10_000;
const TIME_BETWEEN_CHECKS_MS = 20;
const IS_READY_SCRIPT = 'document.querySelector("[data-ready]") !== null';
const WINDOW_CLOSED = "The window was closed.";

export interface WalkLooksOptions {
  readonly host: AuthorityHost;
  readonly getMainWindow: () => BrowserWindow | undefined;
  readonly daemonEntryPath: string;
  readonly preloadPath: string;
  readonly shellUrl: string;
  readonly agentSetup: AgentSetup;
}

type WindowRequested = Extract<AuthorityEvent, { readonly kind: "window_requested" }>;
type CleanUp = () => Promise<void> | void;

function sizeOf(window: BrowserWindow): { readonly width: number; readonly height: number } {
  return window.isMinimized() ? window.getNormalBounds() : window.getContentBounds();
}

async function whenReady(window: BrowserWindow): Promise<void> {
  const giveUpAt = Date.now() + LONGEST_START_MS;
  while (!(await window.webContents.executeJavaScript(IS_READY_SCRIPT))) {
    if (Date.now() > giveUpAt) {
      throw new Error("The hidden window did not start in time.");
    }
    await new Promise((resolve) => setTimeout(resolve, TIME_BETWEEN_CHECKS_MS));
  }
}

export class WalkLooks {
  private readonly options: WalkLooksOptions;
  private lastLook: Promise<void> = Promise.resolve();
  private hiddenWindow: BrowserWindow | undefined;
  private isClosed = false;

  constructor(options: WalkLooksOptions) {
    this.options = options;
  }

  answers(event: AuthorityEvent): boolean {
    if (event.kind !== "window_requested" || event.request.kind !== "look_at_walk") {
      return false;
    }
    const { walk } = event.request;
    this.lastLook = this.lastLook.then(() => this.answer(event, walk));
    return true;
  }

  async close(): Promise<void> {
    this.isClosed = true;
    this.hiddenWindow?.destroy();
    await this.lastLook;
  }

  private async answer({ requestId }: WindowRequested, walk: WalkToLookAt): Promise<void> {
    const outcome = await this.look(walk).then(
      (looksAtWalk) => ({ looksAtWalk }),
      (error: unknown) => ({ problem: error instanceof Error ? error.message : String(error) }),
    );
    await this.options.host.client
      .call("windowAnswered", { requestId, outcome })
      .catch(() => undefined);
  }

  private async look(walk: WalkToLookAt): Promise<LooksAtWalk> {
    const cleanUps: CleanUp[] = [];
    try {
      return await this.lookInHiddenWindow(walk, cleanUps);
    } finally {
      for (const cleanUp of cleanUps.reverse()) {
        await cleanUp();
      }
    }
  }

  private async lookInHiddenWindow(walk: WalkToLookAt, cleanUps: CleanUp[]): Promise<LooksAtWalk> {
    const mainWindow = this.options.getMainWindow();
    if (this.isClosed || !mainWindow) {
      throw new Error(WINDOW_CLOSED);
    }
    const { settings } = await this.options.host.client.call("loadDesk", {});
    const hiddenHost = await this.startHiddenHost(cleanUps);
    if (settings) {
      await hiddenHost.client.call("saveSettings", { ...settings, calmMotion: true });
    }
    const hiddenWindow = await this.openHiddenWindow(hiddenHost, sizeOf(mainWindow), cleanUps);
    await whenReady(hiddenWindow);
    await hiddenHost.client.call("openFile", { path: walk.uri });
    return hiddenHost.client.call("lookAtWalk", { path: walk.uri, steps: walk.steps });
  }

  private async startHiddenHost(cleanUps: CleanUp[]): Promise<AuthorityHost> {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-text-look-"));
    cleanUps.push(() => fs.rm(stateDir, { recursive: true, force: true }).catch(() => undefined));
    const hiddenHost = await startAuthorityHost({
      daemonEntryPath: this.options.daemonEntryPath,
      env: {
        ...process.env,
        IRUDD_PROFILE: `look${crypto.randomBytes(6).toString("hex")}`,
        IRUDD_STATE_DIR: stateDir,
        IRUDD_SOCKET_PATH: undefined,
        IRUDD_SECRET_PATH: undefined,
      },
      moveToTrash: () => Promise.reject(new Error("The hidden window deletes nothing.")),
      onEvent: (event) => {
        if (this.hiddenWindow && !this.hiddenWindow.isDestroyed()) {
          this.hiddenWindow.webContents.send(SHELL_EVENT_CHANNELS.authorityEvent, event);
        }
      },
    });
    cleanUps.push(hiddenHost.shutdown);
    return hiddenHost;
  }

  private async openHiddenWindow(
    hiddenHost: AuthorityHost,
    size: { readonly width: number; readonly height: number },
    cleanUps: CleanUp[],
  ): Promise<BrowserWindow> {
    const { host, preloadPath, shellUrl, agentSetup } = this.options;
    if (this.isClosed) {
      throw new Error(WINDOW_CLOSED);
    }
    const ownSession = await this.lockedSession();
    const getHiddenWindow = (): BrowserWindow | undefined => this.hiddenWindow;
    const hiddenWindow = createLockedWindow({
      preloadPath,
      shellUrl,
      size,
      isHidden: true,
      session: ownSession,
      onClosed: () => {
        this.hiddenWindow = undefined;
        hiddenHost.client.close();
      },
    });
    this.hiddenWindow = hiddenWindow;
    cleanUps.push(() => hiddenWindow.destroy());
    const previews = new PreviewFiles(hiddenHost);
    previews.install(ownSession);
    cleanUps.push(() => previews.uninstall(ownSession));
    registerIpcHandlers({
      ipc: hiddenWindow.webContents.ipc,
      host: hiddenHost,
      previews,
      pictures: new MarkPictures(host.endpoint.stateDir, getHiddenWindow),
      agentSetup,
      getMainWindow: getHiddenWindow,
      assertShellSender: createShellSenderGuard({ shellUrl, getMainWindow: getHiddenWindow }),
    });
    keepCallsOffTheNetwork(hiddenWindow.webContents);
    await hiddenWindow.loadURL(shellUrl);
    return hiddenWindow;
  }

  private async lockedSession(): Promise<Session> {
    const ownSession = session.fromPartition(SESSION_NAME);
    allowOnlyWhatTheWindowNeeds(ownSession, this.options.shellUrl);
    await sendRequestsNowhere(ownSession);
    return ownSession;
  }
}
