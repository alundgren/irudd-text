import path from "node:path";
import { utilityProcess, type UtilityProcess } from "electron";
import {
  AuthorityIpcClient,
  isMessageToHost,
  type AuthorityEvent,
  type LocalIpcEndpoint,
  type MessageFromHost,
} from "@irudd-text/authority";

const STARTUP_TIMEOUT_MS = 10_000;
const SHUTDOWN_TIMEOUT_MS = 3_000;

export interface AuthorityHost {
  readonly endpoint: LocalIpcEndpoint;
  readonly client: AuthorityIpcClient;
  readonly shutdown: () => Promise<void>;
}

function tellAuthority(child: UtilityProcess, message: MessageFromHost): void {
  child.postMessage(message);
}

function moveToTrashWhenAsked(
  child: UtilityProcess,
  moveToTrash: (entryPath: string) => Promise<void>,
): void {
  child.on("message", (message: unknown) => {
    if (isMessageToHost(message) && message.kind === "move_to_trash") {
      const { requestId } = message;
      moveToTrash(message.path).then(
        () => tellAuthority(child, { kind: "moved_to_trash", requestId }),
        (error: unknown) => {
          const problem = error instanceof Error ? error.message : String(error);
          tellAuthority(child, { kind: "moved_to_trash", requestId, problem });
        },
      );
    }
  });
}

interface ReadyAuthority {
  readonly endpoint: LocalIpcEndpoint;
  readonly secret?: string | undefined;
}

function waitForProcessReady(child: UtilityProcess): Promise<ReadyAuthority> {
  return new Promise<ReadyAuthority>((resolve, reject) => {
    let settled = false;

    const onMessage = (message: unknown): void => {
      if (isMessageToHost(message) && message.kind === "ready") {
        finish(() => resolve({ endpoint: message.endpoint, secret: message.secret }));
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
  readonly moveToTrash: (entryPath: string) => Promise<void>;
  readonly onUnexpectedExit?: ((code: number) => void) | undefined;
}): Promise<AuthorityHost> {
  const child = utilityProcess.fork(path.resolve(options.daemonEntryPath), [], {
    env: withoutUnsetVariables(options.env),
    serviceName: "irudd-text-authority",
    stdio: "pipe",
  });

  moveToTrashWhenAsked(child, options.moveToTrash);
  child.stdout?.resume();
  const startupStderr: string[] = [];
  const onStartupStderr = (chunk: string): void => {
    if (startupStderr.length < 32) {
      startupStderr.push(chunk);
    }
  };
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", onStartupStderr);

  let ready: ReadyAuthority;
  try {
    ready = await waitForProcessReady(child);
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

  const { endpoint, secret } = ready;
  const client = new AuthorityIpcClient({
    endpoint,
    secret,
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
        tellAuthority(child, { kind: "shutdown" });
      } catch {
        child.kill();
      }
      await exitPromise;
    },
  };
}
