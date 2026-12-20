import path from "node:path";
import { utilityProcess, type UtilityProcess } from "electron";
import {
  AuthorityIpcClient,
  type AuthorityEvent,
  type LocalIpcEndpoint,
} from "@irudd-text/authority";

const STARTUP_TIMEOUT_MS = 10_000;
const SHUTDOWN_TIMEOUT_MS = 3_000;

export interface AuthorityHost {
  readonly endpoint: LocalIpcEndpoint;
  readonly client: AuthorityIpcClient;
  readonly shutdown: () => Promise<void>;
}

interface ReadyMessage {
  readonly kind: "ready";
  readonly endpoint: LocalIpcEndpoint;
}

function isReadyMessage(value: unknown): value is ReadyMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { readonly kind?: unknown }).kind === "ready" &&
    typeof (value as { readonly endpoint?: unknown }).endpoint === "object"
  );
}

function waitForProcessReady(child: UtilityProcess): Promise<LocalIpcEndpoint> {
  return new Promise<LocalIpcEndpoint>((resolve, reject) => {
    let settled = false;
    const finish = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outcome();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new Error("Authority utilityProcess timed out before ready.")));
    }, STARTUP_TIMEOUT_MS);

    child.on("message", (message: unknown) => {
      if (isReadyMessage(message)) {
        finish(() => resolve(message.endpoint));
      }
    });

    child.once("exit", (code) => {
      finish(() =>
        reject(new Error(`Authority utilityProcess exited before ready (code=${code}).`)),
      );
    });
  });
}

function waitForProcessExit(child: UtilityProcess): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, SHUTDOWN_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export async function startAuthorityHost(options: {
  readonly daemonEntryPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly onEvent: (event: AuthorityEvent) => void;
}): Promise<AuthorityHost> {
  const child = utilityProcess.fork(path.resolve(options.daemonEntryPath), [], {
    env: options.env as Record<string, string>,
    serviceName: "irudd-text-authority",
    stdio: "pipe",
  });

  const stderrChunks: string[] = [];
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderrChunks.push(chunk);
  });

  let endpoint: LocalIpcEndpoint;
  try {
    endpoint = await waitForProcessReady(child);
  } catch (error) {
    child.kill();
    const detail = stderrChunks.join("").trim();
    throw new Error(
      detail.length > 0
        ? `${error instanceof Error ? error.message : String(error)}\n${detail}`
        : error instanceof Error
          ? error.message
          : String(error),
    );
  }

  const client = new AuthorityIpcClient({
    endpoint,
    clientName: "desktop-shell",
    role: "renderer",
    subscribeEvents: true,
  });
  client.onEvent(options.onEvent);
  await client.connect();

  let closed = false;
  return {
    endpoint,
    client,
    shutdown: async () => {
      if (closed) {
        return;
      }
      closed = true;
      client.close();
      const exitPromise = waitForProcessExit(child);
      try {
        child.postMessage({ kind: "shutdown" });
      } catch {
        child.kill();
      }
      await exitPromise;
    },
  };
}
