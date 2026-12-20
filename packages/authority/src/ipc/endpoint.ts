import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const DEFAULT_PROFILE_NAME = "default";
const SOCKET_DIR_MODE = 0o700;
const SECRET_FILE_MODE = 0o600;
const PROBE_TIMEOUT_MS = 250;

export interface LocalIpcEndpoint {
  readonly profile: string;
  readonly socketPath: string;
  readonly secretPath: string;
  readonly stateDir: string;
}

function sanitizeSegment(value: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 24) : "user";
}

export function resolveDefaultStateDir(profile: string = DEFAULT_PROFILE_NAME): string {
  const safeProfile = sanitizeSegment(profile);
  if (process.platform === "win32") {
    const localAppData = process.env["LOCALAPPDATA"] ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "irudd-text", safeProfile);
  }
  return path.join(os.homedir(), ".local", "state", "irudd-text", safeProfile);
}

export function resolveLocalIpcEndpoint(options?: {
  readonly profile?: string | undefined;
  readonly stateDir?: string | undefined;
  readonly socketPath?: string | undefined;
  readonly secretPath?: string | undefined;
}): LocalIpcEndpoint {
  const profile = sanitizeSegment(options?.profile ?? DEFAULT_PROFILE_NAME);
  const stateDir = options?.stateDir ?? resolveDefaultStateDir(profile);
  const secretPath = options?.secretPath ?? path.join(stateDir, `${profile}.secret`);

  if (options?.socketPath) {
    return { profile, socketPath: options.socketPath, secretPath, stateDir };
  }

  if (process.platform === "win32") {
    const userSegment = sanitizeSegment(os.userInfo().username);
    return {
      profile,
      socketPath: `\\\\.\\pipe\\irudd-text-${userSegment}-${profile}`,
      secretPath,
      stateDir,
    };
  }

  const uidSegment =
    typeof process.getuid === "function"
      ? String(process.getuid())
      : sanitizeSegment(os.userInfo().username);
  const shortSocketDir = path.join(os.tmpdir(), `irudd-text-${uidSegment}`);
  return {
    profile,
    socketPath: path.join(shortSocketDir, `${profile}.sock`),
    secretPath,
    stateDir,
  };
}

export function ensureSocketDirectory(endpoint: LocalIpcEndpoint): void {
  fs.mkdirSync(endpoint.stateDir, { recursive: true, mode: SOCKET_DIR_MODE });
  if (process.platform !== "win32") {
    const socketDir = path.dirname(endpoint.socketPath);
    fs.mkdirSync(socketDir, { recursive: true, mode: SOCKET_DIR_MODE });
    fs.chmodSync(socketDir, SOCKET_DIR_MODE);
  }
}

export function writeHandshakeSecret(secretPath: string): string {
  const secret = crypto.randomBytes(32).toString("hex");
  fs.mkdirSync(path.dirname(secretPath), { recursive: true, mode: SOCKET_DIR_MODE });
  fs.writeFileSync(secretPath, secret, { encoding: "utf8", mode: SECRET_FILE_MODE });
  if (process.platform !== "win32") {
    fs.chmodSync(secretPath, SECRET_FILE_MODE);
  }
  return secret;
}

export function readHandshakeSecret(secretPath: string): string | undefined {
  try {
    const value = fs.readFileSync(secretPath, "utf8").trim();
    return value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export function verifyHandshakeSecret(expected: string, actual: string): boolean {
  const expectedBytes = Buffer.from(expected, "utf8");
  const actualBytes = Buffer.from(actual, "utf8");
  if (expectedBytes.length !== actualBytes.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBytes, actualBytes);
}

function isUnixSocketAlive(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      probe.destroy();
      resolve(false);
    }, PROBE_TIMEOUT_MS);
    probe.once("connect", () => {
      clearTimeout(timer);
      probe.end();
      resolve(true);
    });
    probe.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export async function clearStaleUnixSocket(socketPath: string): Promise<void> {
  if (process.platform === "win32") {
    return;
  }
  if (!fs.existsSync(socketPath)) {
    return;
  }
  const alive = await isUnixSocketAlive(socketPath);
  if (alive) {
    throw new Error(`An irudd-text authority is already listening on ${socketPath}.`);
  }
  fs.unlinkSync(socketPath);
}
