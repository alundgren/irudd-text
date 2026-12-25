import * as Schema from "effect/Schema";
import { HUMAN_ACTOR_ID } from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import type { AuthorityEvent, AuthorityService } from "../authority/authority-service.ts";
import type { AuthorityMessagePort } from "./host-channel.ts";
import { CancelFrameSchema, RequestFrameSchema } from "./protocol.ts";

export interface RendererAttachments {
  attach(connection: unknown): void;
  detach(connection: unknown): void;
  clear(): void;
}

export interface RendererPortSession {
  readonly close: () => void;
}

export interface AttachRendererPortOptions {
  readonly authority: AuthorityService;
  readonly port: AuthorityMessagePort;
  readonly allowedMethods?: ReadonlySet<string> | undefined;
  readonly renderers?: RendererAttachments | undefined;
  readonly dispatch: (
    authority: AuthorityService,
    actorId: typeof HUMAN_ACTOR_ID,
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  readonly onClosed?: (() => void) | undefined;
}

const isCancelFrame = Schema.is(CancelFrameSchema);
const decodeRequestFrame = Schema.decodeUnknownSync(RequestFrameSchema);

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createRendererAttachments(authority: AuthorityService): RendererAttachments {
  const attached = new Set<unknown>();
  return {
    attach(connection: unknown): void {
      attached.add(connection);
      authority.window.attach();
    },
    detach(connection: unknown): void {
      if (attached.delete(connection) && attached.size === 0) {
        authority.window.detach();
      }
    },
    clear(): void {
      attached.clear();
    },
  };
}

export function attachRendererPortSession(options: AttachRendererPortOptions): RendererPortSession {
  const { authority, port, allowedMethods, renderers, dispatch, onClosed } = options;
  const runningRequests = new Map<string, AbortController>();
  let closed = false;

  const post = (payload: unknown): void => {
    if (closed) {
      return;
    }
    try {
      port.postMessage(payload);
    } catch {
      cleanup(true);
    }
  };

  let unsubscribe: (() => void) | undefined;
  const cleanup = (shouldClosePort: boolean): void => {
    if (closed) {
      return;
    }
    closed = true;
    for (const controller of runningRequests.values()) {
      controller.abort();
    }
    runningRequests.clear();
    unsubscribe?.();
    unsubscribe = undefined;
    if (renderers) {
      renderers.detach(port);
    } else {
      authority.window.detach();
    }
    onClosed?.();
    if (shouldClosePort) {
      try {
        port.close();
      } catch {
        return;
      }
    }
  };

  const handleMessage = (data: unknown): void => {
    if (closed) {
      return;
    }
    if (isCancelFrame(data)) {
      runningRequests.get(data.id)?.abort();
      return;
    }
    let request;
    try {
      request = decodeRequestFrame(data);
    } catch (error) {
      post({
        kind: "response",
        id: "",
        ok: false,
        error: { code: "invalid_request", message: formatErrorMessage(error) },
      });
      return;
    }
    if (allowedMethods && !allowedMethods.has(request.method)) {
      post({
        kind: "response",
        id: request.id,
        ok: false,
        error: {
          code: "method_not_allowed",
          message: `Authority method is not allowed for renderer: ${request.method}`,
        },
      });
      return;
    }
    if (runningRequests.has(request.id)) {
      post({
        kind: "response",
        id: request.id,
        ok: false,
        error: {
          code: "invalid_request",
          message: `Duplicate active authority request id: ${request.id}`,
        },
      });
      return;
    }

    const controller = new AbortController();
    runningRequests.set(request.id, controller);
    void dispatch(authority, HUMAN_ACTOR_ID, request.method, request.params, controller.signal)
      .then((result) => {
        post({ kind: "response", id: request.id, ok: true, result });
      })
      .catch((error: unknown) => {
        post({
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
        if (runningRequests.get(request.id) === controller) {
          runningRequests.delete(request.id);
        }
      });
  };

  port.on("message", ({ data }) => handleMessage(data));
  port.on("close", () => cleanup(false));

  if (renderers) {
    renderers.attach(port);
  } else {
    authority.window.attach();
  }
  unsubscribe = authority.subscribe((event: AuthorityEvent) => {
    post({ kind: "event", event });
  });
  post({
    kind: "event",
    event: { kind: "agent_presence", presence: authority.desk.presence } satisfies AuthorityEvent,
  });
  if (!closed) {
    try {
      port.start();
    } catch {
      cleanup(true);
    }
  }

  return {
    close: () => cleanup(true),
  };
}
