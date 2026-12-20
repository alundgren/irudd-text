import fs from "node:fs";
import net from "node:net";
import * as Schema from "effect/Schema";
import { HUMAN_ACTOR_ID, type ActorId, type DocumentUri } from "@irudd-text/core";
import type { AuthorityEvent, AuthorityService } from "../authority/authority-service.ts";
import {
  clearStaleUnixSocket,
  ensureSocketDirectory,
  verifyHandshakeSecret,
  writeEndpointCredentialsAtomic,
  type LocalIpcEndpoint,
} from "./endpoint.ts";
import {
  ApplyRawChangesParamsSchema,
  CloseBufferParamsSchema,
  CreateUntitledParamsSchema,
  EditBufferParamsSchema,
  GetBufferSnapshotParamsSchema,
  HelloFrameSchema,
  IPC_PROTOCOL_VERSION,
  ListFolderFilesParamsSchema,
  OpenFileParamsSchema,
  OpenFolderParamsSchema,
  ReadBufferParamsSchema,
  RequestFrameSchema,
  ResolveDiskConflictParamsSchema,
  SaveBufferParamsSchema,
  UndoRedoParamsSchema,
  UpdateSelectionParamsSchema,
  UpdateViewportParamsSchema,
} from "./protocol.ts";

const MAX_HELLO_BYTES = 4 * 1024;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const HANDSHAKE_TIMEOUT_MS = 2_000;

interface ConnectionContext {
  readonly actorId: ActorId;
  readonly role: "agent" | "renderer";
  readonly socket: net.Socket;
}

type MethodHandler = (authority: AuthorityService, actorId: ActorId, params: unknown) => unknown;

function sendJsonLine(socket: net.Socket, payload: unknown): void {
  if (!socket.destroyed && socket.writable) {
    socket.write(`${JSON.stringify(payload)}\n`);
  }
}

function decodeParams<S extends Schema.Decoder<unknown, never>>(
  schema: S,
  input: unknown,
): S["Type"] {
  return Schema.decodeUnknownSync(schema)(input);
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const METHOD_HANDLERS: Readonly<Record<string, MethodHandler>> = {
  openFolder: (authority, _actorId, params) => {
    const parsed = decodeParams(OpenFolderParamsSchema, params);
    return authority.openFolder(parsed.path);
  },
  listFolderFiles: (authority, _actorId, params) => {
    const parsed = decodeParams(ListFolderFilesParamsSchema, params);
    return authority.listFolderFiles(parsed.path, parsed.limit);
  },
  openFile: (authority, _actorId, params) => {
    const parsed = decodeParams(OpenFileParamsSchema, params);
    return authority.openFile(parsed.path, {
      line: parsed.line,
      column: parsed.column,
      activate: parsed.activate,
    });
  },
  createUntitled: (authority, _actorId, params) => {
    const parsed = decodeParams(CreateUntitledParamsSchema, params);
    return authority.createUntitled(parsed.content);
  },
  closeBuffer: (authority, _actorId, params) => {
    const parsed = decodeParams(CloseBufferParamsSchema, params);
    authority.closeBuffer(parsed.uri as DocumentUri);
    return { ok: true };
  },
  getBufferSnapshot: (authority, _actorId, params) => {
    const parsed = decodeParams(GetBufferSnapshotParamsSchema, params);
    return authority.getBufferSnapshot(parsed.uri as DocumentUri) ?? null;
  },
  readBuffer: (authority, _actorId, params) => {
    const parsed = decodeParams(ReadBufferParamsSchema, params);
    return authority.readBuffer({
      uri: parsed.uri as DocumentUri,
      startLine: parsed.startLine,
      endLine: parsed.endLine,
      maxBytes: parsed.maxBytes,
    });
  },
  editBuffer: (authority, actorId, params) => {
    const parsed = decodeParams(EditBufferParamsSchema, params);
    return authority.editBuffer({
      uri: parsed.uri as DocumentUri,
      actorId,
      loadId: parsed.loadId,
      baseRev: parsed.baseRev,
      edits: parsed.edits,
    });
  },
  applyRawChanges: (authority, actorId, params) => {
    const parsed = decodeParams(ApplyRawChangesParamsSchema, params);
    return authority.applyRawChanges({
      uri: parsed.uri as DocumentUri,
      actorId,
      baseRev: parsed.baseRev,
      changes: parsed.changes,
      clientEditId: parsed.clientEditId,
      selectionAfter: parsed.selectionAfter,
      groupable: parsed.groupable,
    });
  },
  saveBuffer: (authority, _actorId, params) => {
    const parsed = decodeParams(SaveBufferParamsSchema, params);
    return authority.saveBuffer(parsed.uri as DocumentUri, { force: parsed.force });
  },
  undo: (authority, actorId, params) => {
    const parsed = decodeParams(UndoRedoParamsSchema, params);
    return authority.undo(parsed.uri as DocumentUri, actorId);
  },
  redo: (authority, actorId, params) => {
    const parsed = decodeParams(UndoRedoParamsSchema, params);
    return authority.redo(parsed.uri as DocumentUri, actorId);
  },
  resolveDiskConflict: (authority, _actorId, params) => {
    const parsed = decodeParams(ResolveDiskConflictParamsSchema, params);
    return authority.resolveDiskConflict(parsed.uri as DocumentUri, parsed.resolution);
  },
  updateSelection: (authority, actorId, params) => {
    const parsed = decodeParams(UpdateSelectionParamsSchema, params);
    authority.updateSelection(parsed.uri as DocumentUri, actorId, parsed.selection);
    return { ok: true };
  },
  updateViewport: (authority, _actorId, params) => {
    const parsed = decodeParams(UpdateViewportParamsSchema, params);
    authority.updateViewport({
      ...parsed,
      uri: parsed.uri as DocumentUri,
    });
    return { ok: true };
  },
  detachWindow: (authority) => {
    authority.detachWindow();
    return { ok: true };
  },
  getEditorState: (authority) => authority.getEditorState(),
};

export async function dispatchAuthorityMethod(
  authority: AuthorityService,
  actorId: ActorId,
  method: string,
  params: unknown,
): Promise<unknown> {
  const handler = METHOD_HANDLERS[method];
  if (!handler) {
    throw new Error(`Unknown authority method: ${method}`);
  }
  return handler(authority, actorId, params);
}

export interface AuthorityIpcServer {
  readonly endpoint: LocalIpcEndpoint;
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
  let request;
  try {
    request = decodeParams(RequestFrameSchema, parsedJson);
  } catch (error) {
    sendJsonLine(context.socket, {
      kind: "response",
      id: "",
      ok: false,
      error: { code: "invalid_request", message: formatErrorMessage(error) },
    });
    return;
  }

  void dispatchAuthorityMethod(authority, context.actorId, request.method, request.params)
    .then((result) => {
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
        error: { code: "authority_error", message: formatErrorMessage(error) },
      });
    });
}

function attachSocketConnection(options: {
  readonly authority: AuthorityService;
  readonly socket: net.Socket;
  readonly getHandshakeSecret: () => string | undefined;
  readonly allocateConnectionId: () => number;
  readonly sockets: Set<net.Socket>;
  readonly rendererSockets: Set<net.Socket>;
  readonly eventCleanups: Map<net.Socket, () => void>;
}): void {
  const {
    authority,
    socket,
    getHandshakeSecret,
    allocateConnectionId,
    sockets,
    rendererSockets,
    eventCleanups,
  } = options;
  sockets.add(socket);
  let buffer = "";
  let context: ConnectionContext | undefined;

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
      hello = decodeParams(HelloFrameSchema, parsedJson);
    } catch {
      sendJsonLine(socket, {
        kind: "error",
        code: "invalid_hello",
        message: "Invalid handshake frame.",
      });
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
      socket.destroy();
      return;
    }
    clearTimeout(handshakeTimer);
    const actorId =
      hello.role === "renderer"
        ? HUMAN_ACTOR_ID
        : `agent:${sanitizeClientLabel(hello.clientName)}:${allocateConnectionId()}`;
    context = { actorId, role: hello.role, socket };
    if (hello.role === "renderer") {
      rendererSockets.add(socket);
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
    const cleanup = eventCleanups.get(socket);
    if (cleanup) {
      cleanup();
      eventCleanups.delete(socket);
    }
    if (rendererSockets.delete(socket) && rendererSockets.size === 0) {
      authority.detachWindow();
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
  const rendererSockets = new Set<net.Socket>();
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
      rendererSockets,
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
    close: async () => {
      for (const cleanup of eventCleanups.values()) {
        cleanup();
      }
      eventCleanups.clear();
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.clear();
      rendererSockets.clear();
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
