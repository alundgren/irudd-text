import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { resolveLocalIpcEndpoint } from "@irudd-text/authority";
import { NodeStdioLayer } from "../node-stdio.ts";
import { createMcpStdioServerLayer } from "../server.ts";

async function main(): Promise<void> {
  const endpoint = resolveLocalIpcEndpoint({
    profile: process.env["IRUDD_PROFILE"],
    stateDir: process.env["IRUDD_STATE_DIR"],
    socketPath: process.env["IRUDD_SOCKET_PATH"],
    secretPath: process.env["IRUDD_SECRET_PATH"],
  });

  const { client, layer } = createMcpStdioServerLayer({
    endpoint,
    clientName: process.env["IRUDD_CLIENT_NAME"] ?? "mcp-stdio",
  });

  const runnable = Layer.launch(
    layer.pipe(
      Layer.provide(NodeStdioLayer),
      Layer.provide(Layer.succeed(Logger.LogToStderr, true)),
    ),
  );
  try {
    await Effect.runPromise(runnable);
  } finally {
    client.close();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
