import crypto from "node:crypto";
import * as Schema from "effect/Schema";
import type { LocalIpcEndpoint } from "./endpoint.ts";

const LocalIpcEndpointSchema = Schema.Struct({
  profile: Schema.String,
  stateDir: Schema.String,
  socketPath: Schema.String,
  secretPath: Schema.String,
});

const MessageToHostSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ready"),
    endpoint: LocalIpcEndpointSchema,
    secret: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("move_to_trash"),
    requestId: Schema.String,
    path: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("mark_availability"),
    canSendMarks: Schema.Boolean,
  }),
]);

const MessageFromHostSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("shutdown") }),
  Schema.Struct({
    kind: Schema.Literal("moved_to_trash"),
    requestId: Schema.String,
    problem: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("attach_renderer_port"),
    allowedMethods: Schema.optional(Schema.Array(Schema.String)),
  }),
]);

export type MessageToHost = typeof MessageToHostSchema.Type;
export type MessageFromHost = typeof MessageFromHostSchema.Type;

export const isMessageToHost = Schema.is(MessageToHostSchema);
const isMessageFromHost = Schema.is(MessageFromHostSchema);

export interface AuthorityMessagePort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { readonly data?: unknown }) => void): void;
  on(event: "close", listener: () => void): void;
  start(): void;
  close(): void;
}

export interface HostPort {
  postMessage(message: unknown): void;
  on(
    event: "message",
    listener: (event: {
      readonly data?: unknown;
      readonly ports?: readonly AuthorityMessagePort[];
    }) => void,
  ): void;
}

export interface HostChannelHandlers {
  readonly onShutdown: () => void;
  readonly onAttachRendererPort?: (
    port: AuthorityMessagePort,
    allowedMethods: ReadonlySet<string> | undefined,
  ) => void;
}

export class HostChannel {
  private readonly port: HostPort;
  private readonly waitingForTrash = new Map<string, (problem: string | undefined) => void>();

  constructor(port: HostPort, handlers: HostChannelHandlers) {
    this.port = port;
    port.on("message", ({ data, ports }) => {
      if (!isMessageFromHost(data)) {
        return;
      }
      if (data.kind === "shutdown") {
        handlers.onShutdown();
        return;
      }
      if (data.kind === "attach_renderer_port") {
        const rendererPort = ports?.[0];
        if (rendererPort) {
          const allowedMethods = data.allowedMethods ? new Set(data.allowedMethods) : undefined;
          handlers.onAttachRendererPort?.(rendererPort, allowedMethods);
        }
        return;
      }
      this.waitingForTrash.get(data.requestId)?.(data.problem);
      this.waitingForTrash.delete(data.requestId);
    });
  }

  announceReady(endpoint: LocalIpcEndpoint, secret?: string): void {
    this.send({ kind: "ready", endpoint, ...(secret === undefined ? {} : { secret }) });
  }

  announceMarkAvailability(canSendMarks: boolean): void {
    this.send({ kind: "mark_availability", canSendMarks });
  }

  moveToTrash(entryPath: string): Promise<void> {
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.waitingForTrash.set(requestId, (problem) => {
        if (problem === undefined) {
          resolve();
        } else {
          reject(new Error(problem));
        }
      });
      this.send({ kind: "move_to_trash", requestId, path: entryPath });
    });
  }

  private send(message: MessageToHost): void {
    this.port.postMessage(message);
  }
}
