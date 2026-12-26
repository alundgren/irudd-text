import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { McpProtocol, McpServer } from "effect/ai";
import type * as Stdio from "effect/Stdio";
import { AuthorityIpcClient, type LocalIpcEndpoint, type T3Chat } from "@irudd-text/authority";
import { createEditorMcpRegistrations } from "./tools.ts";

const MCP_SERVER_NAME = "irudd-text";
const MCP_SERVER_VERSION = "0.1.0";
const MCP_SERVER_INSTRUCTIONS =
  "See and do everything the user can in the running irudd-text editor. editor_state and window_look show what is there, window_act does things in the window. editor_open opens a folder or file, and file_list_show opens folders in the file list. buffer_edit edits the in-memory buffer only and never saves automatically; use buffer_save to write to disk. The user points at things by drawing marks in the window: when they send marks, a message with a questionId arrives in this chat. Call marks_read with it, act, and reply with marks_answer. There is nothing to wait or poll for. Use files_show to explain something across several files.";

const NAME_BEFORE_INTRODUCTION = "Agent";

export interface StdioBridgeOptions {
  readonly endpoint: LocalIpcEndpoint;
  readonly t3Chat?: T3Chat | undefined;
  readonly workingFolder?: string | undefined;
}

export function createMcpStdioServerLayer(options: StdioBridgeOptions): {
  readonly client: AuthorityIpcClient;
  readonly layer: Layer.Layer<McpServer.McpServer, unknown, Stdio.Stdio>;
} {
  const client = new AuthorityIpcClient({
    endpoint: options.endpoint,
    clientName: NAME_BEFORE_INTRODUCTION,
    role: "agent",
    t3Chat: options.t3Chat,
    workingFolder: options.workingFolder,
  });

  const registrations = createEditorMcpRegistrations(client);
  const layer = McpServer.layerStdio({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
    instructions: MCP_SERVER_INSTRUCTIONS,
    protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
    onStdinEnd: "drain",
    registrations,
  }).pipe(Layer.provide(Layer.succeed(Logger.LogToStderr, true)));

  return { client, layer };
}
