import net from "node:net";
import type { DocumentUri, SelectionRange, TextChange, ViewportSnapshot } from "@irudd-text/core";
import type {
  AuthorityEvent,
  BufferEditOutcome,
  EditorStateSnapshot,
  OpenBufferSummary,
  OpenFileResult,
  SaveBufferResult,
} from "../authority/authority-types.ts";
import type { BufferReadResult } from "../authority/buffer-read.ts";
import type { StructuredBufferEdit } from "../authority/edit-translation.ts";
import type { PersistedFolderRecord } from "../persistence/recovery-store.ts";
import { readEndpointCredentials, type LocalIpcEndpoint } from "./endpoint.ts";
import { IPC_PROTOCOL_VERSION } from "./protocol.ts";

const CONNECT_TIMEOUT_MS = 1_500;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_CLIENT_FRAME_BYTES = 16 * 1024 * 1024;

const RETRYABLE_READ_METHODS = new Set<string>([
  "getBufferSnapshot",
  "readBuffer",
  "getEditorState",
  "listFolderFiles",
]);

export class AuthorityUnavailableError extends Error {
  readonly code = "authority_unavailable";

  constructor(message = "irudd-text is not running.") {
    super(message);
    this.name = "AuthorityUnavailableError";
  }
}

interface PendingCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface AuthorityClientOptions {
  readonly endpoint: LocalIpcEndpoint;
  readonly clientName: string;
  readonly role: "agent" | "renderer";
  readonly subscribeEvents?: boolean | undefined;
}

export class AuthorityIpcClient {
  private readonly options: AuthorityClientOptions;
  private readonly pending = new Map<string, PendingCall>();
  private readonly eventListeners = new Set<(event: AuthorityEvent) => void>();
  private socket: net.Socket | undefined;
  private connectPromise: Promise<void> | undefined;
  private actorId: string | undefined;
  private nextRequestId = 1;

  constructor(options: AuthorityClientOptions) {
    this.options = options;
  }

  get currentActorId(): string | undefined {
    return this.actorId;
  }

  onEvent(listener: (event: AuthorityEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  async connect(): Promise<void> {
    if (this.socket && !this.socket.destroyed && this.actorId !== undefined) {
      return;
    }
    if (!this.connectPromise) {
      this.connectPromise = this.openConnection().finally(() => {
        this.connectPromise = undefined;
      });
    }
    return this.connectPromise;
  }

  close(): void {
    this.failAllPending(new AuthorityUnavailableError("Authority client closed."));
    this.resetSocket();
  }

  async openFolder(folderPath: string): Promise<PersistedFolderRecord> {
    return (await this.call("openFolder", { path: folderPath })) as PersistedFolderRecord;
  }

  async listFolderFiles(folderPath: string, limit?: number): Promise<readonly string[]> {
    return (await this.call("listFolderFiles", {
      path: folderPath,
      ...(limit === undefined ? {} : { limit }),
    })) as readonly string[];
  }

  async openFile(
    filePath: string,
    options?: {
      readonly line?: number | undefined;
      readonly column?: number | undefined;
      readonly activate?: boolean | undefined;
    },
  ): Promise<OpenFileResult> {
    return (await this.call("openFile", {
      path: filePath,
      ...(options?.line === undefined ? {} : { line: options.line }),
      ...(options?.column === undefined ? {} : { column: options.column }),
      ...(options?.activate === undefined ? {} : { activate: options.activate }),
    })) as OpenFileResult;
  }

  async createUntitled(content?: string): Promise<OpenFileResult> {
    return (await this.call(
      "createUntitled",
      content === undefined ? {} : { content },
    )) as OpenFileResult;
  }

  async closeBuffer(uri: DocumentUri): Promise<void> {
    await this.call("closeBuffer", { uri });
  }

  async getBufferSnapshot(uri: DocumentUri): Promise<{
    readonly summary: OpenBufferSummary;
    readonly content: string;
    readonly selection: SelectionRange;
    readonly diskConflictContent?: string | undefined;
  } | null> {
    return (await this.call("getBufferSnapshot", { uri })) as {
      readonly summary: OpenBufferSummary;
      readonly content: string;
      readonly selection: SelectionRange;
      readonly diskConflictContent?: string | undefined;
    } | null;
  }

  async readBuffer(options: {
    readonly uri: DocumentUri;
    readonly startLine?: number | undefined;
    readonly endLine?: number | undefined;
    readonly maxBytes?: number | undefined;
  }): Promise<BufferReadResult> {
    return (await this.call("readBuffer", {
      uri: options.uri,
      ...(options.startLine === undefined ? {} : { startLine: options.startLine }),
      ...(options.endLine === undefined ? {} : { endLine: options.endLine }),
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    })) as BufferReadResult;
  }

  async editBuffer(options: {
    readonly uri: DocumentUri;
    readonly loadId: string;
    readonly baseRev: number;
    readonly edits: readonly StructuredBufferEdit[];
  }): Promise<BufferEditOutcome> {
    return (await this.call("editBuffer", options)) as BufferEditOutcome;
  }

  async applyRawChanges(options: {
    readonly uri: DocumentUri;
    readonly baseRev: number;
    readonly changes: readonly TextChange[];
    readonly clientEditId?: string | undefined;
    readonly selectionAfter?: SelectionRange | undefined;
    readonly groupable?: boolean | undefined;
  }): Promise<BufferEditOutcome> {
    return (await this.call("applyRawChanges", {
      uri: options.uri,
      baseRev: options.baseRev,
      changes: options.changes,
      ...(options.clientEditId === undefined ? {} : { clientEditId: options.clientEditId }),
      ...(options.selectionAfter === undefined ? {} : { selectionAfter: options.selectionAfter }),
      ...(options.groupable === undefined ? {} : { groupable: options.groupable }),
    })) as BufferEditOutcome;
  }

  async saveBuffer(
    uri: DocumentUri,
    options?: { readonly force?: boolean | undefined },
  ): Promise<SaveBufferResult> {
    return (await this.call("saveBuffer", {
      uri,
      ...(options?.force === undefined ? {} : { force: options.force }),
    })) as SaveBufferResult;
  }

  async undo(uri: DocumentUri): Promise<BufferEditOutcome> {
    return (await this.call("undo", { uri })) as BufferEditOutcome;
  }

  async redo(uri: DocumentUri): Promise<BufferEditOutcome> {
    return (await this.call("redo", { uri })) as BufferEditOutcome;
  }

  async resolveDiskConflict(
    uri: DocumentUri,
    resolution: "keep_buffer" | "reload_disk",
  ): Promise<OpenBufferSummary> {
    return (await this.call("resolveDiskConflict", { uri, resolution })) as OpenBufferSummary;
  }

  async updateSelection(uri: DocumentUri, selection: SelectionRange): Promise<void> {
    await this.call("updateSelection", { uri, selection });
  }

  async updateViewport(snapshot: ViewportSnapshot): Promise<void> {
    await this.call("updateViewport", snapshot);
  }

  async detachWindow(): Promise<void> {
    await this.call("detachWindow", {});
  }

  async getEditorState(): Promise<EditorStateSnapshot> {
    return (await this.call("getEditorState", {})) as EditorStateSnapshot;
  }

  private async call(method: string, params: unknown): Promise<unknown> {
    const hadExistingConnection = this.socket !== undefined && !this.socket.destroyed;
    try {
      return await this.sendRequest(method, params);
    } catch (error) {
      if (
        hadExistingConnection &&
        RETRYABLE_READ_METHODS.has(method) &&
        error instanceof AuthorityUnavailableError
      ) {
        this.resetSocket();
        return this.sendRequest(method, params);
      }
      throw error;
    }
  }

  private async sendRequest(method: string, params: unknown): Promise<unknown> {
    await this.connect();
    const socket = this.socket;
    if (!socket || socket.destroyed) {
      throw new AuthorityUnavailableError();
    }

    const id = String(this.nextRequestId++);
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Authority RPC request timed out: ${method}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      socket.write(`${JSON.stringify({ kind: "request", id, method, params })}\n`);
    });
  }

  private resetSocket(): void {
    if (this.socket) {
      this.socket.destroy();
      this.socket = undefined;
    }
    this.actorId = undefined;
  }

  private openConnection(): Promise<void> {
    const credentials = readEndpointCredentials(this.options.endpoint.secretPath);
    if (!credentials) {
      return Promise.reject(new AuthorityUnavailableError());
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let lineBuffer = "";
      const socket = net.createConnection(credentials.socketPath);

      const finishError = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };

      const timer = setTimeout(() => {
        finishError(new AuthorityUnavailableError("Timed out connecting to irudd-text."));
      }, CONNECT_TIMEOUT_MS);

      const handleIncomingLine = (line: string): void => {
        if (line.length === 0) {
          return;
        }
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!settled) {
          if (parsed["kind"] === "welcome" && typeof parsed["actorId"] === "string") {
            settled = true;
            clearTimeout(timer);
            this.socket = socket;
            this.actorId = parsed["actorId"];
            resolve();
            return;
          }
          finishError(
            new AuthorityUnavailableError(
              typeof parsed["message"] === "string"
                ? parsed["message"]
                : "Authority handshake rejected.",
            ),
          );
          return;
        }
        this.handleAuthenticatedMessage(parsed);
      };

      socket.setEncoding("utf8");
      socket.once("connect", () => {
        socket.write(
          `${JSON.stringify({
            kind: "hello",
            protocolVersion: IPC_PROTOCOL_VERSION,
            secret: credentials.secret,
            clientName: this.options.clientName,
            role: this.options.role,
            ...(this.options.subscribeEvents ? { subscribeEvents: true } : {}),
          })}\n`,
        );
      });

      socket.on("data", (chunk: string) => {
        lineBuffer += chunk;
        let newlineIndex = lineBuffer.indexOf("\n");
        while (newlineIndex >= 0) {
          if (newlineIndex > MAX_CLIENT_FRAME_BYTES) {
            socket.destroy();
            return;
          }
          const line = lineBuffer.slice(0, newlineIndex);
          lineBuffer = lineBuffer.slice(newlineIndex + 1);
          handleIncomingLine(line);
          newlineIndex = lineBuffer.indexOf("\n");
        }
        if (lineBuffer.length > MAX_CLIENT_FRAME_BYTES) {
          socket.destroy();
        }
      });

      socket.on("error", () => {
        if (!settled) {
          finishError(new AuthorityUnavailableError());
          return;
        }
        this.handleDisconnect(socket);
      });

      socket.on("close", () => {
        if (!settled) {
          finishError(new AuthorityUnavailableError());
          return;
        }
        this.handleDisconnect(socket);
      });
    });
  }

  private handleAuthenticatedMessage(message: Record<string, unknown>): void {
    if (message["kind"] === "event") {
      const event = message["event"] as AuthorityEvent;
      for (const listener of this.eventListeners) {
        listener(event);
      }
      return;
    }
    if (message["kind"] !== "response" || typeof message["id"] !== "string") {
      return;
    }
    const entry = this.pending.get(message["id"]);
    if (!entry) {
      return;
    }
    this.pending.delete(message["id"]);
    clearTimeout(entry.timer);
    if (message["ok"] === true) {
      entry.resolve(message["result"]);
    } else {
      const errorPayload = message["error"] as { readonly message?: string } | undefined;
      entry.reject(new Error(errorPayload?.message ?? "Authority request failed."));
    }
  }

  private handleDisconnect(closedSocket: net.Socket): void {
    if (this.socket !== closedSocket) {
      return;
    }
    this.socket = undefined;
    this.actorId = undefined;
    this.failAllPending(new AuthorityUnavailableError("Lost connection to irudd-text."));
  }

  private failAllPending(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }
}
