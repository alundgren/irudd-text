import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "./migrations.ts";

const SWEEP_INTERVAL_MS = 5 * 60 * 1_000;

interface Sweep {
  readonly name: string;
  readonly run: () => void;
}

export class StateDatabase {
  readonly sqlite: DatabaseSync;
  private readonly sweeps: Sweep[] = [];
  private readonly sweepTimer: NodeJS.Timeout;

  constructor(databasePath: string) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.sqlite = new DatabaseSync(databasePath);
    try {
      this.sqlite.exec("PRAGMA busy_timeout = 5000;");
      this.runInTransaction(() => this.migrate());
      this.sqlite.exec("PRAGMA journal_mode = WAL;");
      this.sqlite.exec("PRAGMA synchronous = NORMAL;");
    } catch (error) {
      this.sqlite.close();
      throw error;
    }
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  runInTransaction(work: () => void): void {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  registerSweep(name: string, run: () => void): void {
    this.sweeps.push({ name, run });
  }

  sweep(): void {
    for (const { name, run } of this.sweeps) {
      try {
        run();
      } catch (error) {
        process.stderr.write(`Database sweep "${name}" failed: ${String(error)}\n`);
      }
    }
  }

  close(): void {
    clearInterval(this.sweepTimer);
    this.sqlite.close();
  }

  private migrate(): void {
    const version = this.readVersion();
    if (version > MIGRATIONS.length) {
      throw new Error(
        `The irudd-text database was made by a newer version (${version}, this one knows ${MIGRATIONS.length}). Update irudd-text to open it.`,
      );
    }
    for (const migration of MIGRATIONS.slice(version)) {
      this.sqlite.exec(migration);
    }
    this.sqlite.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  }

  private readVersion(): number {
    const row = this.sqlite.prepare("PRAGMA user_version").get() as {
      readonly user_version: number;
    };
    return row.user_version;
  }
}
