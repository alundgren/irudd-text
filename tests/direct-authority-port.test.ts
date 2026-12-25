import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MessageChannel } from "node:worker_threads";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AuthorityIpcClient,
  AuthorityService,
  attachRendererPortSession,
  createRendererAttachments,
  dispatchAuthorityMethod,
  resolveLocalIpcEndpoint,
  startAuthorityIpcServer,
  type AuthorityEvent,
  type AuthorityMessagePort,
} from "@irudd-text/authority";
import {
  AUTHORITY_PORT_CHANNEL,
  CANCELLED_IPC_RESULT_TAG,
  FORWARDED_AUTHORITY_METHODS,
  SHELL_EVENT_CHANNELS,
} from "../apps/desktop/src/ipc.contract.ts";
import { createAuthorityPortRequestHandler } from "../apps/desktop/src/main/authority-port-broker.ts";
import {
  AuthorityPortClient,
  type PreloadMessagePort,
} from "../apps/desktop/src/preload/authority-port-client.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";
const STEP_TIMEOUT_MS = 8_000;
const cleanups: Array<() => Promise<void> | void> = [];
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = STEP_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("Timed out waiting for direct authority port condition.");
}

function createDirectPortPair(): {
  readonly authorityPort: AuthorityMessagePort;
  readonly preloadPort: PreloadMessagePort;
} {
  const channel = new MessageChannel();
  let authorityStarted = false;
  const bufferedForAuthority: unknown[] = [];
  const messageListeners: Array<(event: { readonly data?: unknown }) => void> = [];
  const closeListeners: Array<() => void> = [];

  channel.port1.on("message", (data: unknown) => {
    if (!authorityStarted) {
      bufferedForAuthority.push(data);
      return;
    }
    for (const listener of messageListeners) {
      listener({ data });
    }
  });
  channel.port1.on("close", () => {
    for (const listener of closeListeners) {
      listener();
    }
  });

  const authorityPort: AuthorityMessagePort = {
    postMessage: (message) => channel.port1.postMessage(message),
    on(
      event: "message" | "close",
      listener: ((event: { readonly data?: unknown }) => void) | (() => void),
    ) {
      if (event === "message") {
        messageListeners.push(listener as (event: { readonly data?: unknown }) => void);
      } else {
        closeListeners.push(listener as () => void);
      }
    },
    start() {
      if (authorityStarted) {
        return;
      }
      authorityStarted = true;
      channel.port1.start();
      const queued = bufferedForAuthority.splice(0, bufferedForAuthority.length);
      for (const data of queued) {
        for (const listener of messageListeners) {
          listener({ data });
        }
      }
    },
    close() {
      channel.port1.close();
    },
  };

  const preloadPort: PreloadMessagePort = {
    addEventListener(_type, listener) {
      channel.port2.on("message", (data: unknown) => listener({ data }));
    },
    postMessage: (message) => channel.port2.postMessage(message),
    start: () => channel.port2.start(),
    close: () => channel.port2.close(),
  };

  cleanups.push(() => {
    channel.port1.close();
    channel.port2.close();
  });

  return { authorityPort, preloadPort };
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

afterAll(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("direct authority MessagePort transport", () => {
  it("flushes pre-attach calls in FIFO order, preserves edit/save/undo ordering, and streams events", async () => {
    const root = await makeTempDir("irudd-direct-port-");
    const filePath = path.join(root, "doc.txt");
    await fs.writeFile(filePath, "hello\n", "utf8");
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    cleanups.push(() => authority.close());

    const client = new AuthorityPortClient();
    const { authorityPort, preloadPort } = createDirectPortPair();
    const allowedMethods = new Set<string>(FORWARDED_AUTHORITY_METHODS);
    const session = attachRendererPortSession({
      authority,
      port: authorityPort,
      allowedMethods,
      dispatch: dispatchAuthorityMethod,
    });
    cleanups.push(() => session.close());

    const openedPromise = client.call("openFile", { path: filePath, includeSnapshot: true });
    client.attachPort(preloadPort);

    const events: AuthorityEvent[] = [];
    const unsubscribe = client.onEvent((event) => events.push(event));
    cleanups.push(unsubscribe);

    const opened = (await openedPromise) as { readonly uri: string; readonly rev: number };
    expect(events.some((event) => event.kind === "agent_presence")).toBe(true);

    const edit1 = client.call("applyRawChanges", {
      uri: opened.uri,
      baseRev: opened.rev,
      changes: [{ from: 5, to: 5, insert: " world" }],
      clientEditId: "e-1",
      groupable: false,
    });
    const edit2 = client.call("applyRawChanges", {
      uri: opened.uri,
      baseRev: opened.rev + 1,
      changes: [{ from: 11, to: 11, insert: "!" }],
      clientEditId: "e-2",
      groupable: false,
    });
    const save = client.call("saveBuffer", { uri: opened.uri });
    const [r1, r2, saved] = (await Promise.all([edit1, edit2, save])) as [
      { readonly applied: boolean; readonly rev: number },
      { readonly applied: boolean; readonly rev: number },
      { readonly saved: boolean },
    ];

    expect(r1).toMatchObject({ applied: true, rev: opened.rev + 1 });
    expect(r2).toMatchObject({ applied: true, rev: opened.rev + 2 });
    expect(saved).toMatchObject({ saved: true });
    expect(await fs.readFile(filePath, "utf8")).toBe("hello world!\n");

    const commitAndSaveOrder = events
      .filter((event) => event.kind === "buffer_committed" || event.kind === "buffer_saved")
      .map((event) =>
        event.kind === "buffer_committed" ? `commit:${event.clientEditId}` : "saved",
      );
    expect(commitAndSaveOrder).toEqual(["commit:e-1", "commit:e-2", "saved"]);

    await client.call("undo", { uri: opened.uri });
    expect(authority.getBufferSnapshot(opened.uri as `file://${string}`)?.content).toBe(
      "hello world\n",
    );
    await client.call("redo", { uri: opened.uri });
    expect(authority.getBufferSnapshot(opened.uri as `file://${string}`)?.content).toBe(
      "hello world!\n",
    );
  });

  it("enforces the renderer method allowlist and rejects invalid frames", async () => {
    const root = await makeTempDir("irudd-direct-allowlist-");
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    cleanups.push(() => authority.close());

    const { authorityPort, preloadPort } = createDirectPortPair();
    const session = attachRendererPortSession({
      authority,
      port: authorityPort,
      allowedMethods: new Set<string>(FORWARDED_AUTHORITY_METHODS),
      dispatch: dispatchAuthorityMethod,
    });
    cleanups.push(() => session.close());

    const replies: Array<Record<string, unknown>> = [];
    preloadPort.addEventListener("message", ({ data }) => {
      if (typeof data === "object" && data !== null) {
        const message = data as Record<string, unknown>;
        if (message["kind"] === "response") {
          replies.push(message);
        }
      }
    });
    preloadPort.start();

    preloadPort.postMessage({
      kind: "request",
      id: "disallowed-1",
      method: "introduceAgent",
      params: { name: "spoofed" },
    });
    preloadPort.postMessage({
      kind: "request",
      id: "disallowed-2",
      method: "answerQuestion",
      params: { questionId: "q1", answers: [], isDone: true },
    });
    preloadPort.postMessage({ kind: "not-a-valid-frame" });
    preloadPort.postMessage({
      kind: "request",
      id: "",
      method: "getEditorState",
      params: {},
    });

    await waitForCondition(() => replies.length === 4);
    expect(replies[0]).toMatchObject({
      kind: "response",
      id: "disallowed-1",
      ok: false,
      error: { code: "method_not_allowed" },
    });
    expect(replies[1]).toMatchObject({
      kind: "response",
      id: "disallowed-2",
      ok: false,
      error: { code: "method_not_allowed" },
    });
    expect(replies[2]).toMatchObject({
      kind: "response",
      id: "",
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(replies[3]).toMatchObject({
      kind: "response",
      id: "",
      ok: false,
      error: { code: "invalid_request" },
    });
  });

  it("rejects duplicate active request ids without overwriting the running request's AbortController", async () => {
    const root = await makeTempDir("irudd-direct-dup-id-");
    const folder = path.join(root, "folder");
    await fs.mkdir(folder);
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    cleanups.push(() => authority.close());

    const signals: AbortSignal[] = [];
    vi.spyOn(authority.folders, "readDirectory").mockImplementation((_dir, _options, signal) => {
      signals.push(signal!);
      return new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });

    const { authorityPort, preloadPort } = createDirectPortPair();
    const session = attachRendererPortSession({
      authority,
      port: authorityPort,
      allowedMethods: new Set<string>(FORWARDED_AUTHORITY_METHODS),
      dispatch: dispatchAuthorityMethod,
    });
    cleanups.push(() => session.close());

    const replies: Array<Record<string, unknown>> = [];
    preloadPort.addEventListener("message", ({ data }) => {
      if (typeof data === "object" && data !== null) {
        const message = data as Record<string, unknown>;
        if (message["kind"] === "response") {
          replies.push(message);
        }
      }
    });
    preloadPort.start();

    preloadPort.postMessage({
      kind: "request",
      id: "dup-1",
      method: "readDirectory",
      params: { path: folder },
    });
    await waitForCondition(() => signals.length === 1);

    preloadPort.postMessage({
      kind: "request",
      id: "dup-1",
      method: "readDirectory",
      params: { path: folder },
    });
    await waitForCondition(() => replies.length === 1);
    expect(replies[0]).toMatchObject({
      kind: "response",
      id: "dup-1",
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);

    preloadPort.postMessage({ kind: "cancel", id: "dup-1" });
    await waitForCondition(() => signals[0]!.aborted);
  });

  it("handles a dead port whose postMessage throws immediately on attach without TDZ or session leak", async () => {
    const root = await makeTempDir("irudd-direct-dead-port-");
    const stateDir = path.join(root, "state");
    const authority = new AuthorityService({
      stateDir,
      enableDiskWatcher: false,
    });
    cleanups.push(() => authority.close());

    const endpoint = resolveLocalIpcEndpoint({
      profile: `dp${crypto.randomBytes(4).toString("hex")}`,
      stateDir,
    });
    const server = await startAuthorityIpcServer(authority, endpoint);
    cleanups.push(() => server.close());

    const closeSpy = vi.fn();
    const startSpy = vi.fn();
    const deadPort: AuthorityMessagePort = {
      postMessage: () => {
        throw new Error("port is already closed");
      },
      on: () => undefined,
      start: startSpy,
      close: closeSpy,
    };

    expect(() =>
      server.attachRendererPort(deadPort, new Set(FORWARDED_AUTHORITY_METHODS)),
    ).not.toThrow();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).not.toHaveBeenCalled();
    expect(authority.window.isAttached).toBe(false);

    await server.close();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("guards throwing postMessage during direct call, attachPort flush, cancel, and timeout", async () => {
    vi.useFakeTimers();
    try {
      const client = new AuthorityPortClient();
      const listeners: Array<(event: { readonly data: unknown }) => void> = [];
      let failCancel = false;
      const posted: Array<Record<string, unknown>> = [];
      const mockPort: PreloadMessagePort = {
        addEventListener(_type, listener) {
          listeners.push(listener);
        },
        postMessage(message: unknown) {
          const frame = message as Record<string, unknown>;
          if (frame["kind"] === "cancel" && failCancel) {
            throw new Error("cancel postMessage failed");
          }
          if (
            frame["kind"] === "request" &&
            typeof frame["params"] === "object" &&
            frame["params"] !== null &&
            "unclonable" in (frame["params"] as Record<string, unknown>)
          ) {
            throw new Error("DataCloneError: function could not be cloned");
          }
          posted.push(frame);
        },
        start: () => undefined,
        close: () => undefined,
      };

      const queuedBad = client.call("getEditorState", { unclonable: () => undefined } as unknown, {
        cancellationId: "bad-queued",
      });
      const queuedGood = client.call("getEditorState", {});

      client.attachPort(mockPort);

      await expect(queuedBad).rejects.toThrow("DataCloneError");
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({ kind: "request", method: "getEditorState" });
      for (const listener of listeners) {
        listener({ data: { kind: "response", id: posted[0]!["id"], ok: true, result: { ok: 1 } } });
      }
      expect(await queuedGood).toEqual({ ok: 1 });
      expect(vi.getTimerCount()).toBe(0);

      const directBad = client.call("getEditorState", { unclonable: () => undefined } as unknown, {
        cancellationId: "bad-direct",
      });
      await expect(directBad).rejects.toThrow("DataCloneError");
      expect(vi.getTimerCount()).toBe(0);

      failCancel = true;
      const cancelledCall = client.call("getEditorState", {}, { cancellationId: "cancel-throw" });
      await client.cancel("cancel-throw");
      expect(await cancelledCall).toEqual({ [CANCELLED_IPC_RESULT_TAG]: true });
      expect(vi.getTimerCount()).toBe(0);

      const timedOutCall = client.call("getEditorState", {});
      const timedOutExpectation = expect(timedOutCall).rejects.toThrow(
        "Authority RPC request timed out: getEditorState",
      );
      await vi.advanceTimersByTimeAsync(10_000);
      await timedOutExpectation;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects existing pending calls when attachPort replaces an active port and preserves newer cancellationIds", async () => {
    const client = new AuthorityPortClient();
    const firstClose = vi.fn();
    const firstListeners: Array<(event: { readonly data: unknown }) => void> = [];
    const firstPosted: Array<Record<string, unknown>> = [];
    const firstPort: PreloadMessagePort = {
      addEventListener: (_type, listener) => {
        firstListeners.push(listener);
      },
      postMessage: (message) => {
        firstPosted.push(message as Record<string, unknown>);
      },
      start: () => undefined,
      close: firstClose,
    };

    const secondListeners: Array<(event: { readonly data: unknown }) => void> = [];
    const secondPosted: Array<Record<string, unknown>> = [];
    const secondPort: PreloadMessagePort = {
      addEventListener: (_type, listener) => {
        secondListeners.push(listener);
      },
      postMessage: (message) => {
        secondPosted.push(message as Record<string, unknown>);
      },
      start: () => undefined,
      close: () => undefined,
    };

    client.attachPort(firstPort);
    const firstShared = client.call("getEditorState", {}, { cancellationId: "shared" });
    const secondShared = client.call("getEditorState", {}, { cancellationId: "shared" });
    for (const listener of firstListeners) {
      listener({
        data: { kind: "response", id: firstPosted[0]!["id"], ok: true, result: "first-done" },
      });
    }
    expect(await firstShared).toBe("first-done");
    await client.cancel("shared");
    expect(await secondShared).toEqual({ [CANCELLED_IPC_RESULT_TAG]: true });

    const stranded = client.call("getEditorState", {});
    client.attachPort(secondPort);
    await expect(stranded).rejects.toThrow("Authority MessagePort was replaced.");
    expect(firstClose).toHaveBeenCalledTimes(1);

    const afterReplace = client.call("getEditorState", {});
    expect(secondPosted).toHaveLength(1);
    for (const listener of secondListeners) {
      listener({
        data: { kind: "response", id: secondPosted[0]!["id"], ok: true, result: "second-ok" },
      });
    }
    expect(await afterReplace).toBe("second-ok");
  });

  it("deduplicates overlapping startup port requests, cleans up failed transfers, and sends authorityLost on post-crash requests", async () => {
    const authorityDeferred = Promise.withResolvers<{
      readonly host: { readonly attachRendererPort: (port: { close(): void }) => boolean };
    }>();
    const frame = { isDestroyed: () => false };
    const sentEvents: Array<{ readonly channel: string; readonly args: unknown[] }> = [];
    const postedPorts: Array<{
      readonly channel: string;
      readonly ports: Array<{ close(): void }>;
    }> = [];
    let postShouldThrow = false;
    let lostReason: string | undefined;

    const mainWindow = {
      isDestroyed: () => false,
      webContents: {
        mainFrame: frame,
        postMessage: (
          channel: string,
          _message: unknown,
          transfer: Array<{ close(): void }> = [],
        ) => {
          if (postShouldThrow) {
            throw new Error("webContents postMessage failed");
          }
          postedPorts.push({ channel, ports: transfer });
        },
        send: (channel: string, ...args: unknown[]) => {
          sentEvents.push({ channel, args });
        },
      },
    };

    const createdChannels: Array<{
      readonly port1: { readonly close: ReturnType<typeof vi.fn> };
      readonly port2: { readonly close: ReturnType<typeof vi.fn> };
    }> = [];
    let attachResult = true;
    const attachRendererPort = vi.fn(() => attachResult);

    const handlePortRequest = createAuthorityPortRequestHandler({
      authority: authorityDeferred.promise,
      getMainWindow: () => mainWindow,
      assertShellSender: () => undefined,
      getAuthorityLostReason: () => lostReason,
      createMessageChannel: () => {
        const pair = { port1: { close: vi.fn() }, port2: { close: vi.fn() } };
        createdChannels.push(pair);
        return pair;
      },
    });

    handlePortRequest({ senderFrame: frame });
    handlePortRequest({ senderFrame: frame });
    authorityDeferred.resolve({ host: { attachRendererPort } });
    await Promise.resolve();
    await Promise.resolve();

    expect(createdChannels).toHaveLength(1);
    expect(attachRendererPort).toHaveBeenCalledTimes(1);
    expect(postedPorts).toHaveLength(1);
    expect(postedPorts[0]!.channel).toBe(AUTHORITY_PORT_CHANNEL);

    attachResult = false;
    handlePortRequest({ senderFrame: frame });
    await Promise.resolve();
    await Promise.resolve();
    expect(createdChannels).toHaveLength(2);
    expect(createdChannels[1]!.port1.close).toHaveBeenCalledTimes(1);
    expect(createdChannels[1]!.port2.close).toHaveBeenCalledTimes(1);
    expect(postedPorts).toHaveLength(1);

    attachResult = true;
    postShouldThrow = true;
    handlePortRequest({ senderFrame: frame });
    await Promise.resolve();
    await Promise.resolve();
    expect(createdChannels).toHaveLength(3);
    expect(createdChannels[2]!.port1.close).not.toHaveBeenCalled();
    expect(createdChannels[2]!.port2.close).toHaveBeenCalledTimes(1);

    lostReason = "Authority process exited unexpectedly (code 1).";
    handlePortRequest({ senderFrame: frame });
    expect(createdChannels).toHaveLength(3);
    expect(sentEvents).toEqual([
      {
        channel: SHELL_EVENT_CHANNELS.authorityLost,
        args: ["Authority process exited unexpectedly (code 1)."],
      },
    ]);
  });

  it("cancels queued and in-flight calls and rejects pending calls on authority loss", async () => {
    const root = await makeTempDir("irudd-direct-cancel-");
    const folder = path.join(root, "folder");
    await fs.mkdir(folder);
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    cleanups.push(() => authority.close());

    const signals: AbortSignal[] = [];
    vi.spyOn(authority.folders, "readDirectory").mockImplementation((_dir, _options, signal) => {
      signals.push(signal!);
      return new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });

    const client = new AuthorityPortClient();
    const queuedCall = client.call("readDirectory", { path: folder }, { cancellationId: "q-1" });
    await client.cancel("q-1");
    expect(await queuedCall).toEqual({ [CANCELLED_IPC_RESULT_TAG]: true });

    const { authorityPort, preloadPort } = createDirectPortPair();
    const session = attachRendererPortSession({
      authority,
      port: authorityPort,
      allowedMethods: new Set<string>(FORWARDED_AUTHORITY_METHODS),
      dispatch: dispatchAuthorityMethod,
    });
    cleanups.push(() => session.close());
    client.attachPort(preloadPort);

    const inflight = client.call("readDirectory", { path: folder }, { cancellationId: "f-1" });
    const lostCall = client.call("readDirectory", { path: root });
    await waitForCondition(() => signals.length === 2);

    await client.cancel("f-1");
    expect(await inflight).toEqual({ [CANCELLED_IPC_RESULT_TAG]: true });
    await waitForCondition(() => signals[0]!.aborted);
    expect(signals[1]!.aborted).toBe(false);

    client.markLost("Authority process exited unexpectedly (code 1).");
    await expect(lostCall).rejects.toThrow("Authority process exited unexpectedly (code 1).");
    await expect(client.call("getEditorState", {})).rejects.toThrow(
      "Authority process exited unexpectedly (code 1).",
    );
    await waitForCondition(() => signals[1]!.aborted);
  });

  it("keeps windowAttached across overlapping reload ports and detaches when the last port closes", async () => {
    const root = await makeTempDir("irudd-direct-reload-");
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    cleanups.push(() => authority.close());

    const renderers = createRendererAttachments(authority);
    const first = createDirectPortPair();
    const second = createDirectPortPair();

    let firstClosed = false;
    let secondClosed = false;
    const firstSession = attachRendererPortSession({
      authority,
      port: first.authorityPort,
      renderers,
      dispatch: dispatchAuthorityMethod,
      onClosed: () => {
        firstClosed = true;
      },
    });
    cleanups.push(() => firstSession.close());
    expect(authority.window.isAttached).toBe(true);

    const secondSession = attachRendererPortSession({
      authority,
      port: second.authorityPort,
      renderers,
      dispatch: dispatchAuthorityMethod,
      onClosed: () => {
        secondClosed = true;
      },
    });
    cleanups.push(() => secondSession.close());
    expect(authority.window.isAttached).toBe(true);

    first.preloadPort.close();
    await waitForCondition(() => firstClosed);
    expect(authority.window.isAttached).toBe(true);

    second.preloadPort.close();
    await waitForCondition(() => secondClosed && !authority.window.isAttached);
    expect(authority.window.isAttached).toBe(false);
  });
});

describe("direct MessagePort in the Electron desktop shell", () => {
  it.concurrent("routes authority traffic directly without Main handlers, preserves preload boundaries, and survives reload", async () => {
    const root = await makeTempDir("irudd-desktop-direct-port-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "notes.txt");
    await fs.writeFile(filePath, "start\n", "utf8");

    const profile = `dp${crypto.randomBytes(4).toString("hex")}`;
    const endpoint = resolveLocalIpcEndpoint({ profile, stateDir });
    const app = await launchHiddenDesktopApp({
      profile: endpoint.profile,
      stateDir: endpoint.stateDir,
      openFilePath: filePath,
    });
    const agentClient = new AuthorityIpcClient({
      endpoint,
      clientName: "direct-port-test",
      role: "agent",
    });

    try {
      const page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);

      const bridgeInspection = await page.evaluate(() => {
        const bridge = (window as unknown as { readonly iruddDesktop: Record<string, unknown> })
          .iruddDesktop;
        const values = Object.values(bridge);
        return {
          hasApplyRawChanges: typeof bridge["applyRawChanges"] === "function",
          allMembersAreFunctions: values.every((value) => typeof value === "function"),
          hasRawMessagePort: values.some((value) => value instanceof MessagePort),
          hasIpcRenderer: "ipcRenderer" in window || "ipcRenderer" in bridge,
          hasDisallowedMethods: [
            "introduceAgent",
            "answerQuestion",
            "editBuffer",
            "readQuestion",
            "showScene",
            "saveUntitledAs",
          ].some((method) => method in bridge),
        };
      });
      expect(bridgeInspection).toEqual({
        hasApplyRawChanges: true,
        allMembersAreFunctions: true,
        hasRawMessagePort: false,
        hasIpcRenderer: false,
        hasDisallowedMethods: false,
      });

      const hasMainAuthorityInvokeHandlers = await app.evaluate(({ ipcMain }) => {
        const handlers = (
          ipcMain as unknown as { readonly _invokeHandlers?: ReadonlyMap<string, unknown> }
        )._invokeHandlers;
        if (!handlers) {
          return false;
        }
        return [...handlers.keys()].some((channel) => channel.startsWith("irudd:authority:"));
      });
      expect(hasMainAuthorityInvokeHandlers).toBe(false);

      const sheet = page.getByRole("region", { name: "notes.txt", exact: true });
      await sheet
        .locator(".irudd-editor-line-text")
        .first()
        .click({ position: { x: 1, y: 12 } });
      await page.keyboard.type("DIRECT ");
      await page.keyboard.press(`${MOD_KEY}+s`);
      await waitForCondition(
        async () => (await fs.readFile(filePath, "utf8")) === "DIRECT start\n",
      );

      await page.reload();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      await waitForCondition(async () => {
        const state = await agentClient.call("getEditorState", {});
        return state.windowAttached;
      });
      await sheet
        .locator(".irudd-editor-line-text")
        .first()
        .click({ position: { x: 1, y: 12 } });
      await page.keyboard.type("AFTER ");
      await page.keyboard.press(`${MOD_KEY}+s`);
      await waitForCondition(
        async () => (await fs.readFile(filePath, "utf8")) === "AFTER DIRECT start\n",
      );
    } finally {
      agentClient.close();
      await app.close();
    }
  });

  it.concurrent("rejects direct bridge calls and locks the editor when the authority utilityProcess crashes", async () => {
    const root = await makeTempDir("irudd-desktop-port-crash-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "crash.txt");
    await fs.writeFile(filePath, "safe\n", "utf8");

    const profile = `cr${crypto.randomBytes(4).toString("hex")}`;
    const endpoint = resolveLocalIpcEndpoint({ profile, stateDir });
    const app = await launchHiddenDesktopApp({
      profile: endpoint.profile,
      stateDir: endpoint.stateDir,
      openFilePath: filePath,
    });

    try {
      const page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      const sheet = page.getByRole("region", { name: "crash.txt", exact: true });
      await sheet.locator(".irudd-editor-line-text").first().waitFor();

      const authorityPid = await app.evaluate(({ app: electronApp }) => {
        const metric = electronApp
          .getAppMetrics()
          .find(
            (entry) =>
              entry.serviceName === "irudd-text-authority" || entry.name === "irudd-text-authority",
          );
        return metric?.pid;
      });
      expect(authorityPid).toBeDefined();
      process.kill(authorityPid!, "SIGKILL");

      await waitForCondition(async () => {
        const result = await page.evaluate(async () => {
          const bridge = (
            window as unknown as {
              readonly iruddDesktop: { readonly getEditorState: (p: object) => Promise<unknown> };
            }
          ).iruddDesktop;
          try {
            await bridge.getEditorState({});
            return "ok";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        });
        return result.includes("Authority process exited unexpectedly");
      });

      await sheet
        .locator(".irudd-editor-line-text")
        .first()
        .click({ position: { x: 1, y: 12 } });
      await page.keyboard.type("SHOULD_NOT_TYPE");
      expect(await sheet.locator(".irudd-editor-line-text").first().textContent()).toBe("safe");

      await page.reload();
      await waitForCondition(async () => {
        const result = await page.evaluate(async () => {
          const bridge = (
            window as unknown as {
              readonly iruddDesktop: { readonly getEditorState: (p: object) => Promise<unknown> };
            }
          ).iruddDesktop;
          try {
            await bridge.getEditorState({});
            return "ok";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        });
        return result.includes("Authority process exited unexpectedly");
      });
    } finally {
      await app.close();
    }
  });
});
