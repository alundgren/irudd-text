import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  FORWARDED_AUTHORITY_METHODS,
  type DesktopBridge,
  type ForwardedAuthorityCalls,
  type MenuAction,
} from "@irudd-text/desktop/src/ipc.contract.ts";
import type {
  DesktopSession,
  DesktopSessionStatus,
} from "@irudd-text/desktop/src/renderer/desktop-session.ts";
import {
  AuthorityIpcClient,
  AuthorityService,
  resolveLocalIpcEndpoint,
  startAuthorityIpcServer,
  type OpenBufferSummary,
} from "@irudd-text/authority";
import type { EditorController } from "@irudd-text/editor-view";
import { HeadlessWindow } from "./headless-window.ts";

const WAIT_TIMEOUT_MS = 2_000;
const WAIT_POLL_INTERVAL_MS = 5;
const DISK_WATCHER_DEBOUNCE_MS = 20;

export interface WindowOverRealIpc {
  readonly session: DesktopSession;
  readonly agent: AuthorityIpcClient;
  readonly status: () => DesktopSessionStatus;
  readonly controller: () => EditorController;
  readonly editorText: () => string;
  readonly typeText: (text: string) => boolean;
  readonly filePath: (fileName: string) => string;
  readonly activeBuffer: () => Promise<OpenBufferSummary>;
  readonly chooseInNextOpenDialog: (fileName: string) => void;
  readonly pressMenu: (action: MenuAction) => void;
  readonly failNextEdit: (message: string) => void;
  readonly loseAuthority: (reason: string) => void;
  readonly close: () => Promise<void>;
}

export async function waitUntil(
  description: string,
  predicate: () => boolean | Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting until ${description}.`);
}

function forwardAuthorityCalls(shellClient: AuthorityIpcClient): ForwardedAuthorityCalls {
  const calls = Object.fromEntries(
    FORWARDED_AUTHORITY_METHODS.map((method) => [
      method,
      (...args: unknown[]): unknown => Reflect.apply(shellClient[method], shellClient, args),
    ]),
  );
  return calls as unknown as ForwardedAuthorityCalls;
}

function createListenerSet<Payload>(): {
  readonly subscribe: (listener: (payload: Payload) => void) => () => void;
  readonly emit: (payload: Payload) => void;
} {
  const listeners = new Set<(payload: Payload) => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit: (payload) => {
      for (const listener of listeners) {
        listener(payload);
      }
    },
  };
}

export async function startWindowOverRealIpc(options: {
  readonly files: Readonly<Record<string, string>>;
  readonly open: string;
}): Promise<WindowOverRealIpc> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-session-"));
  const filePath = (fileName: string): string => path.join(root, fileName);
  for (const [fileName, content] of Object.entries(options.files)) {
    await fs.writeFile(filePath(fileName), content, "utf8");
  }

  const stateDir = path.join(root, "state");
  const endpoint = resolveLocalIpcEndpoint({
    profile: `s${crypto.randomBytes(6).toString("hex")}`,
    stateDir,
  });
  const authority = new AuthorityService({
    stateDir,
    watcherDebounceMs: DISK_WATCHER_DEBOUNCE_MS,
  });
  const server = await startAuthorityIpcServer(authority, endpoint);
  const shellClient = new AuthorityIpcClient({
    endpoint,
    clientName: "test-shell",
    role: "renderer",
    subscribeEvents: true,
  });
  await shellClient.connect();
  await shellClient.openFile(filePath(options.open));
  const agent = new AuthorityIpcClient({ endpoint, clientName: "test-agent", role: "agent" });

  const menuActions = createListenerSet<MenuAction>();
  const authorityLosses = createListenerSet<string>();
  let nextDialogFileName: string | undefined;
  let nextEditFailure: Error | undefined;

  const forwardedCalls = forwardAuthorityCalls(shellClient);
  const bridge: DesktopBridge = {
    ...forwardedCalls,
    applyRawChanges: (payload) => {
      if (nextEditFailure) {
        const failure = nextEditFailure;
        nextEditFailure = undefined;
        return Promise.reject(failure);
      }
      return forwardedCalls.applyRawChanges(payload);
    },
    openFileDialog: async () => {
      if (nextDialogFileName === undefined) {
        return null;
      }
      const chosen = nextDialogFileName;
      nextDialogFileName = undefined;
      return shellClient.openFile(filePath(chosen));
    },
    onAuthorityEvent: (listener) => shellClient.onEvent(listener),
    onMenuAction: menuActions.subscribe,
    onAuthorityLost: authorityLosses.subscribe,
  };

  const window = new HeadlessWindow({ bridge });
  const { session } = window;
  await session.init();

  const controller = (): EditorController => window.requireController();

  return {
    session,
    agent,
    controller,
    filePath,
    status: () => window.requireStatus(),
    editorText: () => controller().text.toString(),
    typeText: (text) => controller().replaceSelection(text),
    activeBuffer: async () => {
      const state = await agent.getEditorState();
      const buffer = state.buffers.find((candidate) => candidate.uri === state.activeUri);
      if (!buffer) {
        throw new Error("The authority has no active buffer.");
      }
      return buffer;
    },
    chooseInNextOpenDialog: (fileName) => {
      nextDialogFileName = fileName;
    },
    pressMenu: menuActions.emit,
    failNextEdit: (message) => {
      nextEditFailure = new Error(message);
    },
    loseAuthority: authorityLosses.emit,
    close: async () => {
      session.dispose();
      agent.close();
      shellClient.close();
      await server.close();
      authority.close();
      await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}
