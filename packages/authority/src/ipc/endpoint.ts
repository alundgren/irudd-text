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

export interface EndpointCredentials {
  readonly socketPath: string;
  readonly secret: string;
}

function sanitizeSegment(value: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 24) : "user";
}

function stableUserTag(): string {
  const rawName = os.userInfo().username;
  const hash = crypto.createHash("sha256").update(rawName).digest("hex").slice(0, 8);
  return `${sanitizeSegment(rawName)}-${hash}`;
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
  const secretPath = options?.secretPath ?? path.join(stateDir, `${profile}.endpoint.json`);

  if (options?.socketPath) {
    return { profile, socketPath: options.socketPath, secretPath, stateDir };
  }

  if (process.platform === "win32") {
    return {
      profile,
      socketPath: `\\\\.\\pipe\\irudd-text-${stableUserTag()}-${profile}`,
      secretPath,
      stateDir,
    };
  }

  const uidSegment =
    typeof process.getuid === "function" ? String(process.getuid()) : stableUserTag();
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
    const stats = fs.lstatSync(socketDir);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error(`Unsafe socket directory: ${socketDir}`);
    }
    if (typeof process.getuid === "function" && stats.uid !== process.getuid()) {
      throw new Error(`Socket directory is not owned by current user: ${socketDir}`);
    }
    fs.chmodSync(socketDir, SOCKET_DIR_MODE);
  }
}

export function writeEndpointCredentialsAtomic(endpoint: LocalIpcEndpoint): string {
  const secret = crypto.randomBytes(32).toString("hex");
  const payload = JSON.stringify({ socketPath: endpoint.socketPath, secret });
  const dir = path.dirname(endpoint.secretPath);
  fs.mkdirSync(dir, { recursive: true, mode: SOCKET_DIR_MODE });
  const tempPath = path.join(
    dir,
    `.endpoint-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, payload, { encoding: "utf8", mode: SECRET_FILE_MODE, flag: "wx" });
    if (process.platform !== "win32") {
      fs.chmodSync(tempPath, SECRET_FILE_MODE);
    }
    fs.renameSync(tempPath, endpoint.secretPath);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
  return secret;
}

export function readEndpointCredentials(secretPath: string): EndpointCredentials | undefined {
  try {
    const raw = fs.readFileSync(secretPath, "utf8").trim();
    if (raw.length === 0) {
      return undefined;
    }
    const parsed = JSON.parse(raw) as { readonly socketPath?: unknown; readonly secret?: unknown };
    if (
      typeof parsed.socketPath !== "string" ||
      parsed.socketPath.length === 0 ||
      typeof parsed.secret !== "string" ||
      parsed.secret.length === 0
    ) {
      return undefined;
    }
    return { socketPath: parsed.socketPath, secret: parsed.secret };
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
