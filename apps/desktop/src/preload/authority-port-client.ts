import type { AuthorityEvent } from "@irudd-text/authority";
import {
  CANCELLED_IPC_RESULT_TAG,
  type CancelledIpcResult,
  type ForwardedAuthorityMethod,
  type ForwardedCallOptions,
} from "../ipc.contract.ts";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_CANCELLATION_ID_LENGTH = 128;
const MAX_BUFFERED_EVENTS = 1_000;
const CANCELLED_SENTINEL: CancelledIpcResult = { [CANCELLED_IPC_RESULT_TAG]: true };

export interface PreloadMessagePort {
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  postMessage(message: unknown): void;
  start(): void;
  close(): void;
}

interface PendingRequest {
  readonly method: ForwardedAuthorityMethod;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly cancellable: boolean;
  readonly cancellationId: string | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface QueuedRequest {
  readonly id: string;
  readonly method: ForwardedAuthorityMethod;
  readonly params: unknown;
}

function isValidCancellationId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= MAX_CANCELLATION_ID_LENGTH
  );
}

function readCancellationId(options: unknown): string | undefined {
  if (typeof options !== "object" || options === null) {
    return undefined;
  }
  const { cancellationId } = options as { readonly cancellationId?: unknown };
  return isValidCancellationId(cancellationId) ? cancellationId : undefined;
}

function readErrorPayload(payload: unknown): { readonly code?: string; readonly message: string } {
  if (typeof payload !== "object" || payload === null) {
    return { message: "Authority request failed." };
  }
  const { code, message } = payload as { readonly code?: unknown; readonly message?: unknown };
  return {
    ...(typeof code === "string" ? { code } : {}),
    message: typeof message === "string" ? message : "Authority request failed.",
  };
}

function closePortQuietly(port: PreloadMessagePort): void {
  try {
    port.close();
  } catch {
    return;
  }
}

export class AuthorityPortClient {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly queued: QueuedRequest[] = [];
  private readonly requestIdByCancellation = new Map<string, string>();
  private readonly eventListeners = new Set<(event: AuthorityEvent) => void>();
  private readonly bufferedEvents: AuthorityEvent[] = [];
  private port: PreloadMessagePort | undefined;
  private lostReason: string | undefined;
  private hadEventListener = false;
  private nextRequestId = 1;

  attachPort(port: PreloadMessagePort): void {
    if (this.lostReason !== undefined) {
      closePortQuietly(port);
      return;
    }
    if (this.port) {
      const previousPort = this.port;
      this.port = undefined;
      this.rejectPending(new Error("Authority MessagePort was replaced."));
      closePortQuietly(previousPort);
    }
    this.port = port;
    port.addEventListener("message", (event) => {
      if (this.port === port) {
        this.handleMessage(event.data);
      }
    });
    port.start();
    const toFlush = this.queued.splice(0, this.queued.length);
    for (const request of toFlush) {
      this.sendNow(request);
    }
  }

  call(
    method: ForwardedAuthorityMethod,
    params: unknown,
    options?: ForwardedCallOptions,
  ): Promise<unknown> {
    if (this.lostReason !== undefined) {
      return Promise.reject(new Error(this.lostReason));
    }
    const id = String(this.nextRequestId++);
    const cancellationId = readCancellationId(options);
    return new Promise<unknown>((resolve, reject) => {
      const entry: PendingRequest = {
        method,
        resolve,
        reject,
        cancellable: cancellationId !== undefined,
        cancellationId,
        timer: undefined,
      };
      this.pending.set(id, entry);
      if (cancellationId !== undefined) {
        this.requestIdByCancellation.set(cancellationId, id);
      }
      const request: QueuedRequest = { id, method, params };
      if (this.port) {
        this.sendNow(request);
      } else {
        this.queued.push(request);
      }
    });
  }

  cancel(cancellationId: unknown): Promise<void> {
    if (!isValidCancellationId(cancellationId)) {
      return Promise.resolve();
    }
    const id = this.requestIdByCancellation.get(cancellationId);
    if (id === undefined) {
      return Promise.resolve();
    }
    const entry = this.takePending(id);
    if (!entry) {
      if (this.requestIdByCancellation.get(cancellationId) === id) {
        this.requestIdByCancellation.delete(cancellationId);
      }
      return Promise.resolve();
    }
    const queuedIndex = this.queued.findIndex((item) => item.id === id);
    if (queuedIndex >= 0) {
      this.queued.splice(queuedIndex, 1);
    } else {
      this.postCancel(id);
    }
    entry.resolve(CANCELLED_SENTINEL);
    return Promise.resolve();
  }

  onEvent(listener: (event: AuthorityEvent) => void): () => void {
    this.hadEventListener = true;
    this.eventListeners.add(listener);
    if (this.bufferedEvents.length > 0) {
      const pendingEvents = this.bufferedEvents.splice(0, this.bufferedEvents.length);
      for (const event of pendingEvents) {
        if (this.eventListeners.has(listener)) {
          listener(event);
        }
      }
    }
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  markLost(reason: string): void {
    if (this.lostReason !== undefined) {
      return;
    }
    this.lostReason = reason;
    if (this.port) {
      const previousPort = this.port;
      this.port = undefined;
      closePortQuietly(previousPort);
    }
    this.queued.length = 0;
    this.rejectPending(new Error(reason));
  }

  private rejectPending(error: Error): void {
    const active = [...this.pending.values()];
    this.pending.clear();
    this.requestIdByCancellation.clear();
    for (const entry of active) {
      if (entry.timer !== undefined) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
      }
      entry.reject(error);
    }
  }

  private postCancel(id: string): void {
    if (!this.port) {
      return;
    }
    try {
      this.port.postMessage({ kind: "cancel", id });
    } catch {
      return;
    }
  }

  private sendNow(request: QueuedRequest): void {
    const entry = this.pending.get(request.id);
    if (!entry || !this.port) {
      return;
    }
    try {
      this.port.postMessage({
        kind: "request",
        id: request.id,
        method: request.method,
        params: request.params,
      });
    } catch (error) {
      const failed = this.takePending(request.id);
      if (failed) {
        failed.reject(error instanceof Error ? error : new Error(String(error)));
      }
      return;
    }
    if (this.pending.get(request.id) !== entry) {
      return;
    }
    entry.timer = setTimeout(() => {
      const timedOut = this.takePending(request.id);
      if (!timedOut) {
        return;
      }
      this.postCancel(request.id);
      timedOut.reject(new Error(`Authority RPC request timed out: ${timedOut.method}`));
    }, REQUEST_TIMEOUT_MS);
  }

  private takePending(id: string): PendingRequest | undefined {
    const entry = this.pending.get(id);
    if (!entry) {
      return undefined;
    }
    this.pending.delete(id);
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    if (
      entry.cancellationId !== undefined &&
      this.requestIdByCancellation.get(entry.cancellationId) === id
    ) {
      this.requestIdByCancellation.delete(entry.cancellationId);
    }
    return entry;
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) {
      return;
    }
    const message = raw as Record<string, unknown>;
    if (message["kind"] === "event") {
      this.dispatchEvent(message["event"] as AuthorityEvent);
      return;
    }
    if (message["kind"] === "response" && typeof message["id"] === "string") {
      this.handleResponse(
        message["id"],
        message["ok"] === true,
        message["result"],
        message["error"],
      );
    }
  }

  private dispatchEvent(event: AuthorityEvent): void {
    if (!this.hadEventListener) {
      if (this.bufferedEvents.length < MAX_BUFFERED_EVENTS) {
        this.bufferedEvents.push(event);
      }
      return;
    }
    for (const listener of this.eventListeners) {
      listener(event);
    }
  }

  private handleResponse(id: string, ok: boolean, result: unknown, rawError: unknown): void {
    const entry = this.takePending(id);
    if (!entry) {
      return;
    }
    if (ok) {
      entry.resolve(result);
      return;
    }
    const { code, message } = readErrorPayload(rawError);
    if (entry.cancellable && code === "request_cancelled") {
      entry.resolve(CANCELLED_SENTINEL);
      return;
    }
    entry.reject(new Error(message));
  }
}
