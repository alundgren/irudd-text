import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { resolveLocalIpcEndpoint, type AuthorityIpcClient } from "@irudd-text/authority";
import { NodeStdioLayer } from "../node-stdio.ts";
import { createMcpStdioServerLayer } from "../server.ts";
import { findT3Chat } from "../t3-chat.ts";

const RECONNECT_EVERY_MS = 3_000;

function keepConnected(client: AuthorityIpcClient): NodeJS.Timeout {
  const connect = (): void => {
    void client.connect().catch(() => undefined);
  };
  connect();
  return setInterval(connect, RECONNECT_EVERY_MS).unref();
}

async function main(): Promise<void> {
  const endpoint = resolveLocalIpcEndpoint({
    profile: process.env["IRUDD_PROFILE"],
    stateDir: process.env["IRUDD_STATE_DIR"],
    socketPath: process.env["IRUDD_SOCKET_PATH"],
    secretPath: process.env["IRUDD_SECRET_PATH"],
  });

  const { client, layer } = createMcpStdioServerLayer({
    endpoint,
    t3Chat: findT3Chat(process.env),
    workingFolder: process.cwd(),
  });

  const runnable = Layer.launch(
    layer.pipe(
      Layer.provide(NodeStdioLayer),
      Layer.provide(Layer.succeed(Logger.LogToStderr, true)),
    ),
  );
  const reconnectTimer = keepConnected(client);
  try {
    await Effect.runPromise(runnable);
  } finally {
    clearInterval(reconnectTimer);
    client.close();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
