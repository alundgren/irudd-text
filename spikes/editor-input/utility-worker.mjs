import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const tempDir = process.env.SPIKE_SQLITE_DIR;
if (!tempDir) {
  throw new Error("SPIKE_SQLITE_DIR environment variable is required.");
}

const databasePath = join(tempDir, "spike.sqlite");
const database = new DatabaseSync(databasePath);

const journalModeRow = database.prepare("PRAGMA journal_mode = WAL").get();
const syncModeRow = database.prepare("PRAGMA synchronous").get();
database.exec(
  "CREATE TABLE IF NOT EXISTS recovery_snapshots (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, content TEXT NOT NULL, updated_at INTEGER NOT NULL)",
);

const upsertStatement = database.prepare(
  "INSERT INTO recovery_snapshots (id, revision, content, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, content = excluded.content, updated_at = excluded.updated_at",
);
const readStatement = database.prepare(
  "SELECT id, revision, length(content) AS byte_length, updated_at FROM recovery_snapshots WHERE id = ?",
);

const parentPort = process.parentPort;
if (!parentPort) {
  throw new Error("utility-worker.mjs must be launched via Electron utilityProcess.fork().");
}

parentPort.on("message", (event) => {
  const request = event.data;
  if (!request || typeof request !== "object") return;

  if (request.type === "ping-sqlite") {
    try {
      const startedAt = performance.now();
      upsertStatement.run(request.id, request.revision, request.content, Date.now());
      const stored = readStatement.get(request.id);
      const elapsedMs = Number((performance.now() - startedAt).toFixed(3));
      parentPort.postMessage({
        requestId: request.requestId,
        ok: true,
        journalMode: String(journalModeRow?.journal_mode ?? "unknown"),
        synchronous: Number(syncModeRow?.synchronous ?? -1),
        stored,
        elapsedMs,
        nodeVersion: process.versions.node,
        pid: process.pid,
      });
    } catch (error) {
      parentPort.postMessage({
        requestId: request.requestId,
        ok: false,
        error: String(error),
      });
    }
    return;
  }

  if (request.type === "shutdown") {
    try {
      database.close();
    } finally {
      process.exit(0);
    }
  }
});

parentPort.postMessage({ type: "ready", pid: process.pid, nodeVersion: process.versions.node });
