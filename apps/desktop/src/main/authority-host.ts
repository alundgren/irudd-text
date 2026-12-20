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

    const onMessage = (message: unknown): void => {
      if (isReadyMessage(message)) {
        finish(() => resolve(message.endpoint));
      }
    };

    const onExit = (code: number): void => {
      finish(() =>
        reject(new Error(`Authority utilityProcess exited before ready (code=${code}).`)),
      );
    };

    const finish = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("message", onMessage);
      child.removeListener("exit", onExit);
      outcome();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new Error("Authority utilityProcess timed out before ready.")));
    }, STARTUP_TIMEOUT_MS);

    child.on("message", onMessage);
    child.once("exit", onExit);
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

function withoutUnsetVariables(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const setVariables: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) {
      setVariables[name] = value;
    }
  }
  return setVariables;
}

export async function startAuthorityHost(options: {
  readonly daemonEntryPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly onEvent: (event: AuthorityEvent) => void;
  readonly onUnexpectedExit?: ((code: number) => void) | undefined;
}): Promise<AuthorityHost> {
  const child = utilityProcess.fork(path.resolve(options.daemonEntryPath), [], {
    env: withoutUnsetVariables(options.env),
    serviceName: "irudd-text-authority",
    stdio: "pipe",
  });

  child.stdout?.resume();
  const startupStderr: string[] = [];
  const onStartupStderr = (chunk: string): void => {
    if (startupStderr.length < 32) {
      startupStderr.push(chunk);
    }
  };
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", onStartupStderr);

  let endpoint: LocalIpcEndpoint;
  try {
    endpoint = await waitForProcessReady(child);
  } catch (error) {
    child.stderr?.removeListener("data", onStartupStderr);
    child.kill();
    const detail = startupStderr.join("").trim();
    throw new Error(
      detail.length > 0
        ? `${error instanceof Error ? error.message : String(error)}\n${detail}`
        : error instanceof Error
          ? error.message
          : String(error),
    );
  }

  child.stderr?.removeListener("data", onStartupStderr);
  child.stderr?.resume();

  let closed = false;
  child.once("exit", (code) => {
    if (!closed) {
      options.onUnexpectedExit?.(code);
    }
  });

  const client = new AuthorityIpcClient({
    endpoint,
    clientName: "desktop-shell",
    role: "renderer",
    subscribeEvents: true,
  });
  client.onEvent(options.onEvent);
  await client.connect();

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
