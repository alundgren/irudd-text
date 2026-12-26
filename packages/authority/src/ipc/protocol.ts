import * as Schema from "effect/Schema";
import { T3ChatSchema } from "../chats/t3-chat.ts";

export const IPC_PROTOCOL_VERSION = 2;

export const HelloFrameSchema = Schema.Struct({
  kind: Schema.Literal("hello"),
  protocolVersion: Schema.Number,
  secret: Schema.String,
  clientName: Schema.String,
  role: Schema.Literals(["agent", "renderer", "host"]),
  subscribeEvents: Schema.optionalKey(Schema.Boolean),
  t3Chat: Schema.optionalKey(T3ChatSchema),
  workingFolder: Schema.optionalKey(Schema.String),
});

export const RequestFrameSchema = Schema.Struct({
  kind: Schema.Literal("request"),
  id: Schema.NonEmptyString,
  method: Schema.String,
  params: Schema.Unknown,
});

export const CancelFrameSchema = Schema.Struct({
  kind: Schema.Literal("cancel"),
  id: Schema.NonEmptyString,
});
