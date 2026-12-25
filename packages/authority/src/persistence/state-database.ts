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
  private readonly beforeCloseHooks: Array<() => void> = [];
  private readonly sweepTimer: NodeJS.Timeout;

  constructor(databasePath: string) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.sqlite = new DatabaseSync(databasePath);
    try {
      this.sqlite.exec("PRAGMA busy_timeout = 5000;");
      if (this.readKnownVersion() < MIGRATIONS.length) {
        this.runInTransaction(() => this.migrate());
      }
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
      if (this.sqlite.isTransaction) {
        this.sqlite.exec("ROLLBACK");
      }
      throw error;
    }
  }

  registerSweep(name: string, run: () => void): void {
    this.sweeps.push({ name, run });
  }

  registerBeforeClose(run: () => void): void {
    this.beforeCloseHooks.push(run);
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
    for (const run of this.beforeCloseHooks) {
      try {
        run();
      } catch (error) {
        process.stderr.write(`Database flush before close failed: ${String(error)}\n`);
      }
    }
    this.sqlite.close();
  }

  private migrate(): void {
    for (const migration of MIGRATIONS.slice(this.readKnownVersion())) {
      this.sqlite.exec(migration);
    }
    this.sqlite.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  }

  private readKnownVersion(): number {
    const row = this.sqlite.prepare("PRAGMA user_version").get() as {
      readonly user_version: number;
    };
    if (row.user_version > MIGRATIONS.length) {
      throw new Error(
        `The irudd-text database was made by a newer version (${row.user_version}, this one knows ${MIGRATIONS.length}). Update irudd-text to open it.`,
      );
    }
    return row.user_version;
  }
}
