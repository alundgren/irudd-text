import { AuthorityService } from "../authority/authority-service.ts";
import { resolveLocalIpcEndpoint } from "../ipc/endpoint.ts";
import { HostChannel, type HostPort } from "../ipc/host-channel.ts";
import { startAuthorityIpcServer, type AuthorityIpcServer } from "../ipc/rpc-server.ts";

const parentPort = (process as { readonly parentPort?: HostPort }).parentPort;

async function main(): Promise<void> {
  const endpoint = resolveLocalIpcEndpoint({
    profile: process.env["IRUDD_PROFILE"],
    stateDir: process.env["IRUDD_STATE_DIR"],
    socketPath: process.env["IRUDD_SOCKET_PATH"],
    secretPath: process.env["IRUDD_SECRET_PATH"],
  });

  let server: AuthorityIpcServer | undefined;
  let unsubscribePresence: (() => void) | undefined;
  let closing = false;
  let authority: AuthorityService | undefined;

  const shutdown = async (): Promise<void> => {
    if (closing) {
      return;
    }
    closing = true;
    unsubscribePresence?.();
    unsubscribePresence = undefined;
    await server?.close();
    await authority?.close();
    process.exit(0);
  };

  const host =
    parentPort &&
    new HostChannel(parentPort, {
      onShutdown: () => void shutdown(),
      onAttachRendererPort: (port, allowedMethods) => {
        if (!server || closing) {
          port.close();
          return;
        }
        server.attachRendererPort(port, allowedMethods);
      },
    });
  authority = new AuthorityService({
    stateDir: endpoint.stateDir,
    moveToTrash: host && ((entryPath) => host.moveToTrash(entryPath)),
  });
  server = await startAuthorityIpcServer(authority, endpoint);

  process.once("SIGINT", () => {
    void shutdown();
  });
  process.once("SIGTERM", () => {
    void shutdown();
  });

  if (host) {
    let lastCanSendMarks: boolean | undefined;
    const announceMarkAvailability = (canSendMarks: boolean): void => {
      if (lastCanSendMarks !== canSendMarks) {
        lastCanSendMarks = canSendMarks;
        host.announceMarkAvailability(canSendMarks);
      }
    };
    unsubscribePresence = authority.subscribe((event) => {
      if (event.kind === "agent_presence") {
        announceMarkAvailability(event.presence.canSendMarks);
      }
    });
    host.announceReady(endpoint, server.secret);
    announceMarkAvailability(authority.desk.presence.canSendMarks);
  } else {
    process.stderr.write(`irudd-text authority listening on ${endpoint.socketPath}\n`);
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
