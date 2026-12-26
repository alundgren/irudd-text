import fs from "node:fs";
import net from "node:net";
import * as Schema from "effect/Schema";
import { HUMAN_ACTOR_ID, type ActorId } from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import type { AuthorityEvent, AuthorityService } from "../authority/authority-service.ts";
import {
  clearStaleUnixSocket,
  ensureSocketDirectory,
  verifyHandshakeSecret,
  writeEndpointCredentialsAtomic,
  type LocalIpcEndpoint,
} from "./endpoint.ts";
import {
  AUTHORITY_API,
  isAuthorityMethod,
  type AuthorityCall,
  type AuthorityMethod,
  type AuthorityParams,
  type AuthorityResult,
} from "./authority-api.ts";
import type { AuthorityMessagePort } from "./host-channel.ts";
import {
  attachRendererPortSession,
  createRendererAttachments,
  type RendererAttachments,
  type RendererPortSession,
} from "./port-server.ts";
import {
  CancelFrameSchema,
  HelloFrameSchema,
  IPC_PROTOCOL_VERSION,
  RequestFrameSchema,
} from "./protocol.ts";

const MAX_HELLO_BYTES = 4 * 1024;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const HANDSHAKE_TIMEOUT_MS = 2_000;
const INTRODUCTION: AuthorityMethod = "introduceAgent";

type ClientRole = "agent" | "renderer" | "host";

interface ConnectionContext {
  readonly actorId: ActorId;
  readonly role: ClientRole;
  readonly socket: net.Socket;
  readonly runningRequests: Map<string, AbortController>;
}

const isCancelFrame = Schema.is(CancelFrameSchema);
const decodeHelloFrame = Schema.decodeUnknownSync(HelloFrameSchema);
const decodeRequestFrame = Schema.decodeUnknownSync(RequestFrameSchema);
const paramDecoders = new Map<AuthorityMethod, (input: unknown) => unknown>();
const pendingSocketWrites = new WeakMap<net.Socket, string[]>();

function paramDecoderFor<Method extends AuthorityMethod>(
  method: Method,
): (input: unknown) => AuthorityParams<Method> {
  let decode = paramDecoders.get(method);
  if (!decode) {
    decode = Schema.decodeUnknownSync(AUTHORITY_API[method].params);
    paramDecoders.set(method, decode);
  }
  return decode as (input: unknown) => AuthorityParams<Method>;
}

function flushSocketWrites(socket: net.Socket): void {
  const queued = pendingSocketWrites.get(socket);
  if (!queued || queued.length === 0) {
    return;
  }
  pendingSocketWrites.delete(socket);
  if (!socket.destroyed && socket.writable) {
    socket.write(queued.length === 1 ? queued[0]! : queued.join(""));
  }
}

function sendJsonLine(socket: net.Socket, payload: unknown): void {
  if (socket.destroyed || !socket.writable) {
    return;
  }
  const line = `${JSON.stringify(payload)}\n`;
  let queued = pendingSocketWrites.get(socket);
  if (queued) {
    queued.push(line);
    return;
  }
  queued = [line];
  pendingSocketWrites.set(socket, queued);
  queueMicrotask(() => flushSocketWrites(socket));
}
function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runAuthorityCall<Method extends AuthorityMethod>(
  authority: AuthorityService,
  actorId: ActorId,
  method: Method,
  params: unknown,
  signal: AbortSignal | undefined,
): unknown {
  const call: AuthorityCall<AuthorityParams<Method>, AuthorityResult<Method>> = AUTHORITY_API[
    method
  ];
  return call.run(authority, paramDecoderFor(method)(params), actorId, signal);
}

export async function dispatchAuthorityMethod(
  authority: AuthorityService,
  actorId: ActorId,
  method: string,
  params: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!isAuthorityMethod(method)) {
    throw new Error(`Unknown authority method: ${method}`);
  }
  return runAuthorityCall(authority, actorId, method, params, signal);
}

export interface AuthorityIpcServer {
  readonly endpoint: LocalIpcEndpoint;
  readonly secret: string;
  readonly attachRendererPort: (
    port: AuthorityMessagePort,
    allowedMethods?: ReadonlySet<string>,
  ) => void;
  readonly close: () => Promise<void>;
}

function sanitizeClientLabel(name: string): string {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 32) : "agent";
}

function handleAuthenticatedLine(
  authority: AuthorityService,
  context: ConnectionContext,
  parsedJson: unknown,
): void {
  if (isCancelFrame(parsedJson)) {
    context.runningRequests.get(parsedJson.id)?.abort();
    return;
  }
  let request;
  try {
    request = decodeRequestFrame(parsedJson);
  } catch (error) {
    sendJsonLine(context.socket, {
      kind: "response",
      id: "",
      ok: false,
      error: { code: "invalid_request", message: formatErrorMessage(error) },
    });
    return;
  }

  const controller = new AbortController();
  context.runningRequests.set(request.id, controller);
  void dispatchAuthorityMethod(
    authority,
    context.actorId,
    request.method,
    request.params,
    controller.signal,
  )
    .then((result) => {
      if (context.role === "agent" && request.method !== INTRODUCTION) {
        authority.desk.agentActed(context.actorId);
      }
      sendJsonLine(context.socket, {
        kind: "response",
        id: request.id,
        ok: true,
        result,
      });
    })
    .catch((error: unknown) => {
      sendJsonLine(context.socket, {
        kind: "response",
        id: request.id,
        ok: false,
        error: {
          code: error instanceof AuthorityError ? error.code : "authority_error",
          message: formatErrorMessage(error),
        },
      });
    })
    .finally(() => {
      if (context.runningRequests.get(request.id) === controller) {
        context.runningRequests.delete(request.id);
      }
    });
}

function attachSocketConnection(options: {
  readonly authority: AuthorityService;
  readonly socket: net.Socket;
  readonly getHandshakeSecret: () => string | undefined;
  readonly allocateConnectionId: () => number;
  readonly sockets: Set<net.Socket>;
  readonly renderers: RendererAttachments;
  readonly eventCleanups: Map<net.Socket, () => void>;
}): void {
  const {
    authority,
    socket,
    getHandshakeSecret,
    allocateConnectionId,
    sockets,
    renderers,
    eventCleanups,
  } = options;
  sockets.add(socket);
  let buffer = "";
  let context: ConnectionContext | undefined;
  const runningRequests = new Map<string, AbortController>();

  const handshakeTimer = setTimeout(() => {
    if (!context) {
      socket.destroy();
    }
  }, HANDSHAKE_TIMEOUT_MS);

  const handleHandshake = (parsedJson: unknown): void => {
    const expectedSecret = getHandshakeSecret();
    if (!expectedSecret) {
      socket.destroy();
      return;
    }
    let hello;
    try {
      hello = decodeHelloFrame(parsedJson);
    } catch {
      sendJsonLine(socket, {
        kind: "error",
        code: "invalid_hello",
        message: "Invalid handshake frame.",
      });
      flushSocketWrites(socket);
      socket.destroy();
      return;
    }
    if (
      hello.protocolVersion !== IPC_PROTOCOL_VERSION ||
      !verifyHandshakeSecret(expectedSecret, hello.secret)
    ) {
      sendJsonLine(socket, {
        kind: "error",
        code: "unauthorized",
        message: "Handshake rejected.",
      });
      flushSocketWrites(socket);
      socket.destroy();
      return;
    }
    clearTimeout(handshakeTimer);
    const actorId =
      hello.role === "agent"
        ? `agent:${sanitizeClientLabel(hello.clientName)}:${allocateConnectionId()}`
        : HUMAN_ACTOR_ID;
    context = { actorId, role: hello.role, socket, runningRequests };
    if (hello.role === "renderer") {
      renderers.attach(socket);
    } else if (hello.role === "agent") {
      authority.desk.agentConnected(actorId, hello.clientName, hello.t3Chat, hello.workingFolder);
    }
    if (hello.subscribeEvents) {
      const unsubscribe = authority.subscribe((event: AuthorityEvent) => {
        sendJsonLine(socket, { kind: "event", event });
      });
      eventCleanups.set(socket, unsubscribe);
    }
    sendJsonLine(socket, {
      kind: "welcome",
      protocolVersion: IPC_PROTOCOL_VERSION,
      actorId,
    });
    if (hello.subscribeEvents) {
      const event: AuthorityEvent = { kind: "agent_presence", presence: authority.desk.presence };
      sendJsonLine(socket, { kind: "event", event });
    }
  };

  const handleLine = (line: string): void => {
    if (line.length === 0) {
      return;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(line);
    } catch {
      socket.destroy();
      return;
    }
    if (!context) {
      handleHandshake(parsedJson);
      return;
    }
    handleAuthenticatedLine(authority, context, parsedJson);
  };

  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const lineLimit = context ? MAX_FRAME_BYTES : MAX_HELLO_BYTES;
      if (newlineIndex > lineLimit) {
        socket.destroy();
        return;
      }
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      handleLine(line);
      if (socket.destroyed) {
        return;
      }
      newlineIndex = buffer.indexOf("\n");
    }
    const pendingLimit = context ? MAX_FRAME_BYTES : MAX_HELLO_BYTES;
    if (buffer.length > pendingLimit) {
      socket.destroy();
    }
  });

  socket.on("close", () => {
    clearTimeout(handshakeTimer);
    sockets.delete(socket);
    for (const controller of runningRequests.values()) {
      controller.abort();
    }
    const cleanup = eventCleanups.get(socket);
    if (cleanup) {
      cleanup();
      eventCleanups.delete(socket);
    }
    if (context?.role === "agent") {
      authority.agentDisconnected(context.actorId);
    }
    if (context?.role === "renderer") {
      renderers.detach(socket);
    }
  });

  socket.on("error", () => {
    socket.destroy();
  });
}

export async function startAuthorityIpcServer(
  authority: AuthorityService,
  endpoint: LocalIpcEndpoint,
): Promise<AuthorityIpcServer> {
  ensureSocketDirectory(endpoint);
  await clearStaleUnixSocket(endpoint.socketPath);

  const sockets = new Set<net.Socket>();
  const renderers = createRendererAttachments(authority);
  const portSessions = new Set<RendererPortSession>();
  const eventCleanups = new Map<net.Socket, () => void>();
  let handshakeSecret: string | undefined;
  let nextConnectionNumber = 1;

  const server = net.createServer((socket) => {
    attachSocketConnection({
      authority,
      socket,
      getHandshakeSecret: () => handshakeSecret,
      allocateConnectionId: () => nextConnectionNumber++,
      sockets,
      renderers,
      eventCleanups,
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint.socketPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  try {
    handshakeSecret = writeEndpointCredentialsAtomic(endpoint);
  } catch (error) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    throw error;
  }

  return {
    endpoint,
    secret: handshakeSecret,
    attachRendererPort: (port, allowedMethods) => {
      let session: RendererPortSession | undefined;
      let closedDuringAttach = false;
      session = attachRendererPortSession({
        authority,
        port,
        allowedMethods,
        renderers,
        dispatch: dispatchAuthorityMethod,
        onClosed: () => {
          if (session) {
            portSessions.delete(session);
          } else {
            closedDuringAttach = true;
          }
        },
      });
      if (!closedDuringAttach) {
        portSessions.add(session);
      }
    },
    close: async () => {
      for (const session of portSessions) {
        session.close();
      }
      portSessions.clear();
      for (const cleanup of eventCleanups.values()) {
        cleanup();
      }
      eventCleanups.clear();
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.clear();
      renderers.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      fs.rmSync(endpoint.secretPath, { force: true });
      if (process.platform !== "win32") {
        fs.rmSync(endpoint.socketPath, { force: true });
      }
    },
  };
}
