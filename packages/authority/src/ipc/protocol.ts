import * as Schema from "effect/Schema";

export const IPC_PROTOCOL_VERSION = 2;

export const HelloFrameSchema = Schema.Struct({
  kind: Schema.Literal("hello"),
  protocolVersion: Schema.Number,
  secret: Schema.String,
  clientName: Schema.String,
  role: Schema.Literals(["agent", "renderer"]),
  subscribeEvents: Schema.optionalKey(Schema.Boolean),
});

export const RequestFrameSchema = Schema.Struct({
  kind: Schema.Literal("request"),
  id: Schema.String,
  method: Schema.String,
  params: Schema.Unknown,
});

export const CancelFrameSchema = Schema.Struct({
  kind: Schema.Literal("cancel"),
  id: Schema.String,
});

export type HelloFrame = typeof HelloFrameSchema.Type;
export type RequestFrame = typeof RequestFrameSchema.Type;
