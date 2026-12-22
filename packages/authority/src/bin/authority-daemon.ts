import { AuthorityService } from "../authority/authority-service.ts";
import { resolveLocalIpcEndpoint } from "../ipc/endpoint.ts";
import { startAuthorityIpcServer } from "../ipc/rpc-server.ts";

interface ParentPortLike {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { readonly data?: unknown }) => void): void;
}

const parentPort = (process as { readonly parentPort?: ParentPortLike }).parentPort;

async function main(): Promise<void> {
  const endpoint = resolveLocalIpcEndpoint({
    profile: process.env["IRUDD_PROFILE"],
    stateDir: process.env["IRUDD_STATE_DIR"],
    socketPath: process.env["IRUDD_SOCKET_PATH"],
    secretPath: process.env["IRUDD_SECRET_PATH"],
  });

  const authority = new AuthorityService({ stateDir: endpoint.stateDir });
  const server = await startAuthorityIpcServer(authority, endpoint);

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) {
      return;
    }
    closing = true;
    await server.close();
    await authority.close();
    process.exit(0);
  };

  process.once("SIGINT", () => {
    void shutdown();
  });
  process.once("SIGTERM", () => {
    void shutdown();
  });

  if (parentPort) {
    parentPort.on("message", (event) => {
      if (
        typeof event.data === "object" &&
        event.data !== null &&
        (event.data as { readonly kind?: unknown }).kind === "shutdown"
      ) {
        void shutdown();
      }
    });
    parentPort.postMessage({
      kind: "ready",
      endpoint,
    });
  } else {
    process.stderr.write(`irudd-text authority listening on ${endpoint.socketPath}\n`);
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
