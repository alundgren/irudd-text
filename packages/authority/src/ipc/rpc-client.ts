import net from "node:net";
import * as Schema from "effect/Schema";
import { AuthorityError, AuthorityErrorCodeSchema, requestCancelled } from "../authority-error.ts";
import type { AuthorityEvent } from "../authority/authority-types.ts";
import {
  AUTHORITY_API,
  type AuthorityCall,
  type AuthorityMethod,
  type AuthorityParams,
  type AuthorityResult,
} from "./authority-api.ts";
import type { T3Chat } from "../chats/t3-chat.ts";
import { readEndpointCredentials, type LocalIpcEndpoint } from "./endpoint.ts";
import { IPC_PROTOCOL_VERSION } from "./protocol.ts";

const CONNECT_TIMEOUT_MS = 1_500;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_CLIENT_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_WORKING_FOLDER_BYTES = 1_024;

export class AuthorityUnavailableError extends Error {
  readonly code = "authority_unavailable";

  constructor(message = "irudd-text is not running.") {
    super(message);
    this.name = "AuthorityUnavailableError";
  }
}

const isKnownErrorCode = Schema.is(AuthorityErrorCodeSchema);
const resultDecoders = new Map<AuthorityMethod, (input: unknown) => unknown>();

function decoderFor<Method extends AuthorityMethod>(
  method: Method,
): (input: unknown) => AuthorityResult<Method> {
  let decode = resultDecoders.get(method);
  if (!decode) {
    decode = Schema.decodeUnknownSync(AUTHORITY_API[method].result);
    resultDecoders.set(method, decode);
  }
  return decode as (input: unknown) => AuthorityResult<Method>;
}

function toCallError(payload: unknown): Error {
  const { code, message = "Authority request failed." } = (payload ?? {}) as {
    readonly code?: unknown;
    readonly message?: string;
  };
  return isKnownErrorCode(code) ? new AuthorityError({ code, message }) : new Error(message);
}

interface PendingCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout> | undefined;
}

export interface AuthorityCallOptions {
  readonly signal?: AbortSignal | undefined;
  readonly waitsForPerson?: boolean | undefined;
}

export interface AuthorityClientOptions {
  readonly endpoint: LocalIpcEndpoint;
  readonly secret?: string | undefined;
  readonly clientName: string;
  readonly role: "agent" | "renderer" | "host";
  readonly subscribeEvents?: boolean | undefined;
  readonly t3Chat?: T3Chat | undefined;
  readonly workingFolder?: string | undefined;
}

export class AuthorityIpcClient {
  private readonly options: AuthorityClientOptions;
  private readonly pending = new Map<string, PendingCall>();
  private readonly eventListeners = new Set<(event: AuthorityEvent) => void>();
  private socket: net.Socket | undefined;
  private connectPromise: Promise<void> | undefined;
  private actorId: string | undefined;
  private nextRequestId = 1;
  private clientName: string;

  constructor(options: AuthorityClientOptions) {
    this.options = options;
    this.clientName = options.clientName;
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

  async introduceAs(name: string): Promise<void> {
    if (name === this.clientName) {
      return;
    }
    this.clientName = name;
    await this.call("introduceAgent", { name });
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

  async call<Method extends AuthorityMethod>(
    method: Method,
    params: AuthorityParams<Method>,
    options?: AuthorityCallOptions,
  ): Promise<AuthorityResult<Method>> {
    const {
      safeToRepeat,
    }: AuthorityCall<AuthorityParams<Method>, AuthorityResult<Method>> = AUTHORITY_API[method];
    const decodeResult = decoderFor(method);
    const hadExistingConnection = this.socket !== undefined && !this.socket.destroyed;
    try {
      return decodeResult(await this.sendRequest(method, params, options));
    } catch (error) {
      if (hadExistingConnection && safeToRepeat && error instanceof AuthorityUnavailableError) {
        this.resetSocket();
        return decodeResult(await this.sendRequest(method, params, options));
      }
      throw error;
    }
  }

  private async sendRequest(
    method: AuthorityMethod,
    params: unknown,
    options: AuthorityCallOptions | undefined,
  ): Promise<unknown> {
    const signal = options?.signal;
    if (signal?.aborted) {
      throw requestCancelled();
    }
    await this.connect();
    if (signal?.aborted) {
      throw requestCancelled();
    }
    const socket = this.socket;
    if (!socket || socket.destroyed) {
      throw new AuthorityUnavailableError();
    }

    const id = String(this.nextRequestId++);
    const abandon = (reason: Error): void => {
      const call = this.pending.get(id);
      if (!call) {
        return;
      }
      this.pending.delete(id);
      clearTimeout(call.timer);
      if (!socket.destroyed) {
        socket.write(`${JSON.stringify({ kind: "cancel", id })}\n`);
      }
      call.reject(reason);
    };
    const cancel = (): void => abandon(requestCancelled());
    signal?.addEventListener("abort", cancel, { once: true });
    return new Promise<unknown>((resolve, reject) => {
      const timer = options?.waitsForPerson
        ? undefined
        : setTimeout(() => {
            abandon(new Error(`Authority RPC request timed out: ${method}`));
          }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      socket.write(`${JSON.stringify({ kind: "request", id, method, params })}\n`);
    }).finally(() => {
      signal?.removeEventListener("abort", cancel);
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
    const credentials =
      this.options.secret !== undefined
        ? { socketPath: this.options.endpoint.socketPath, secret: this.options.secret }
        : readEndpointCredentials(this.options.endpoint.secretPath);
    if (!credentials) {
      return Promise.reject(new AuthorityUnavailableError());
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let unfinishedParts: string[] = [];
      let unfinishedLength = 0;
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
        const workingFolder =
          this.options.workingFolder &&
          Buffer.byteLength(this.options.workingFolder, "utf8") <= MAX_WORKING_FOLDER_BYTES
            ? this.options.workingFolder
            : undefined;
        socket.write(
          `${JSON.stringify({
            kind: "hello",
            protocolVersion: IPC_PROTOCOL_VERSION,
            secret: credentials.secret,
            clientName: this.clientName,
            role: this.options.role,
            ...(this.options.subscribeEvents ? { subscribeEvents: true } : {}),
            ...(this.options.t3Chat ? { t3Chat: this.options.t3Chat } : {}),
            ...(workingFolder ? { workingFolder } : {}),
          })}\n`,
        );
      });

      const takeLine = (end: string): string | undefined => {
        const line = unfinishedParts.length === 0 ? end : unfinishedParts.join("") + end;
        unfinishedParts = [];
        unfinishedLength = 0;
        return line.length > MAX_CLIENT_FRAME_BYTES ? undefined : line;
      };

      socket.on("data", (chunk: string) => {
        let lineStart = 0;
        let newlineIndex = chunk.indexOf("\n");
        while (newlineIndex >= 0) {
          const line = takeLine(chunk.slice(lineStart, newlineIndex));
          if (line === undefined) {
            socket.destroy();
            return;
          }
          handleIncomingLine(line);
          lineStart = newlineIndex + 1;
          newlineIndex = chunk.indexOf("\n", lineStart);
        }
        if (lineStart < chunk.length) {
          unfinishedParts.push(chunk.slice(lineStart));
          unfinishedLength += chunk.length - lineStart;
        }
        if (unfinishedLength > MAX_CLIENT_FRAME_BYTES) {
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
      entry.reject(toCallError(message["error"]));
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
