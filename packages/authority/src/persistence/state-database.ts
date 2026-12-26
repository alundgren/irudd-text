import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "./migrations.ts";

const SWEEP_INTERVAL_MS = 5 * 60 * 1_000;
const WRITE_PROBE_KEY = "__irudd_write_probe__";
const SQLITE_PRIMARY_MASK = 0xff;
const SQLITE_ERROR = 1;
const SQLITE_IOERR_SHORT_READ = 522;
const SQLITE_CORRUPT = 11;
const SQLITE_FORMAT = 24;
const SQLITE_NOTADB = 26;
const SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"] as const;
const EXPECTED_TABLE_PROBES = [
  "SELECT folder_id, root_uri, root_path, opened_at_ms, expanded_paths FROM folders LIMIT 0",
  "SELECT uri, content, last_saved_content, line_ending, has_bom, dirty, rev, updated_at_ms FROM recovery_buffers LIMIT 0",
  "SELECT uri, rev, changes FROM recovery_edits LIMIT 0",
  "SELECT key, value FROM window_state LIMIT 0",
  "SELECT question_id, asked_at_ms, body FROM questions LIMIT 0",
] as const;

export interface RecoveryStatus {
  readonly isProtected: boolean;
  readonly wasDamaged: boolean;
  readonly damagedCopyPath?: string | undefined;
  readonly problem?: string | undefined;
}

export class NewerDatabaseVersionError extends Error {
  constructor(foundVersion: number, supportedVersion: number) {
    super(
      `The irudd-text database was made by a newer version (${foundVersion}, this one knows ${supportedVersion}). Update irudd-text to open it.`,
    );
    this.name = "NewerDatabaseVersionError";
  }
}

class DamagedDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DamagedDatabaseError";
  }
}

interface Sweep {
  readonly name: string;
  readonly run: () => void;
}

interface OpenOutcome {
  readonly sqlite: DatabaseSync;
  readonly isEphemeral: boolean;
  readonly wasDamaged: boolean;
  readonly damagedCopyPath?: string | undefined;
  readonly writeProblem?: string | undefined;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sqliteErrorCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const errcode = (error as { readonly errcode?: unknown }).errcode;
  return typeof errcode === "number" ? errcode : undefined;
}

function isDamagedError(error: unknown, existedBeforeOpen: boolean): boolean {
  if (error instanceof DamagedDatabaseError) {
    return true;
  }
  const errcode = sqliteErrorCode(error);
  if (errcode === undefined) {
    return false;
  }
  if (errcode === SQLITE_IOERR_SHORT_READ) {
    return true;
  }
  const primary = errcode & SQLITE_PRIMARY_MASK;
  if (primary === SQLITE_CORRUPT || primary === SQLITE_NOTADB || primary === SQLITE_FORMAT) {
    return true;
  }
  return existedBeforeOpen && primary === SQLITE_ERROR;
}

function readKnownVersion(sqlite: DatabaseSync): number {
  const row = sqlite.prepare("PRAGMA user_version").get() as {
    readonly user_version: number;
  };
  if (row.user_version > MIGRATIONS.length) {
    throw new NewerDatabaseVersionError(row.user_version, MIGRATIONS.length);
  }
  return row.user_version;
}

function verifyQuickCheck(sqlite: DatabaseSync): void {
  const rows = sqlite.prepare("PRAGMA quick_check(1)").all() as unknown as readonly {
    readonly quick_check: string;
  }[];
  if (rows.length !== 1 || rows[0]?.quick_check !== "ok") {
    throw new DamagedDatabaseError(rows[0]?.quick_check ?? "Database integrity check failed.");
  }
}

function verifyExpectedTables(sqlite: DatabaseSync): void {
  for (const probe of EXPECTED_TABLE_PROBES) {
    try {
      sqlite.prepare(probe).all();
    } catch (error) {
      if (isDamagedError(error, true)) {
        throw new DamagedDatabaseError(formatError(error));
      }
      throw error;
    }
  }
}

function runTransaction(sqlite: DatabaseSync, work: () => void): void {
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    work();
    sqlite.exec("COMMIT");
  } catch (error) {
    if (sqlite.isTransaction) {
      try {
        sqlite.exec("ROLLBACK");
      } catch (rollbackError) {
        process.stderr.write(`Database rollback failed: ${formatError(rollbackError)}\n`);
      }
    }
    throw error;
  }
}

function applyMigrations(sqlite: DatabaseSync, fromVersion: number): void {
  for (const migration of MIGRATIONS.slice(fromVersion)) {
    sqlite.exec(migration);
  }
  sqlite.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
}

function closeQuietly(sqlite: DatabaseSync): void {
  try {
    sqlite.close();
  } catch (error) {
    process.stderr.write(`Database close failed: ${formatError(error)}\n`);
  }
}

function configureJournal(sqlite: DatabaseSync): string | undefined {
  try {
    sqlite.exec("PRAGMA journal_mode = WAL;");
    sqlite.exec("PRAGMA synchronous = NORMAL;");
    return undefined;
  } catch (error) {
    if (isDamagedError(error, true)) {
      throw error;
    }
    return formatError(error);
  }
}

function copySidecarsBeforeClose(databasePath: string, backupPath: string): ReadonlySet<string> {
  const copied = new Set<string>();
  for (const suffix of SIDECAR_SUFFIXES) {
    const source = `${databasePath}${suffix}`;
    if (!fs.existsSync(source)) {
      continue;
    }
    try {
      fs.copyFileSync(source, `${backupPath}${suffix}`);
      copied.add(suffix);
    } catch (error) {
      process.stderr.write(
        `Could not copy damaged database file ${source}: ${formatError(error)}\n`,
      );
    }
  }
  return copied;
}

function openOnDisk(
  databasePath: string,
  onDamagedBeforeClose?: () => void,
): {
  readonly sqlite: DatabaseSync;
  readonly writeProblem?: string | undefined;
} {
  const existedBeforeOpen = !hasNoDatabaseFiles(databasePath);
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const sqlite = new DatabaseSync(databasePath);
  try {
    sqlite.exec("PRAGMA busy_timeout = 5000;");
    const knownVersion = readKnownVersion(sqlite);
    if (!existedBeforeOpen && knownVersion === 0) {
      const writeProblem = configureJournal(sqlite);
      runTransaction(sqlite, () => applyMigrations(sqlite, 0));
      return { sqlite, writeProblem };
    }
    verifyQuickCheck(sqlite);
    if (knownVersion < MIGRATIONS.length) {
      runTransaction(sqlite, () => applyMigrations(sqlite, knownVersion));
    }
    verifyExpectedTables(sqlite);
    const writeProblem = configureJournal(sqlite);
    return { sqlite, writeProblem };
  } catch (error) {
    if (!(error instanceof NewerDatabaseVersionError) && isDamagedError(error, existedBeforeOpen)) {
      onDamagedBeforeClose?.();
    }
    closeQuietly(sqlite);
    throw error;
  }
}

function openInMemory(): DatabaseSync {
  const sqlite = new DatabaseSync(":memory:");
  applyMigrations(sqlite, 0);
  return sqlite;
}

function chooseBackupPath(databasePath: string): string {
  const directory = path.dirname(databasePath);
  const extension = path.extname(databasePath);
  const stem = path.basename(databasePath, extension);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const isUnused = (candidate: string): boolean =>
    !fs.existsSync(candidate) &&
    SIDECAR_SUFFIXES.every((suffix) => !fs.existsSync(`${candidate}${suffix}`));
  const first = path.join(directory, `${stem}.damaged-${stamp}${extension}`);
  if (isUnused(first)) {
    return first;
  }
  for (let attempt = 2; ; attempt++) {
    const candidate = path.join(directory, `${stem}.damaged-${stamp}-${attempt}${extension}`);
    if (isUnused(candidate)) {
      return candidate;
    }
  }
}

function hasNoDatabaseFiles(databasePath: string): boolean {
  return (
    !fs.existsSync(databasePath) &&
    SIDECAR_SUFFIXES.every((suffix) => !fs.existsSync(`${databasePath}${suffix}`))
  );
}

function quarantineDamagedDatabase(
  databasePath: string,
  backupPath: string,
  copiedSidecars: ReadonlySet<string>,
): string | undefined {
  let movedMain = false;
  if (fs.existsSync(databasePath)) {
    try {
      fs.renameSync(databasePath, backupPath);
      movedMain = true;
    } catch (error) {
      process.stderr.write(`Could not move damaged database aside: ${formatError(error)}\n`);
      for (const suffix of copiedSidecars) {
        if (fs.existsSync(`${databasePath}${suffix}`)) {
          try {
            fs.rmSync(`${backupPath}${suffix}`, { force: true });
          } catch (cleanupError) {
            process.stderr.write(
              `Could not remove temporary backup sidecar ${backupPath}${suffix}: ${formatError(cleanupError)}\n`,
            );
          }
        }
      }
      return undefined;
    }
  }
  let movedAny = movedMain || copiedSidecars.size > 0;
  for (const suffix of SIDECAR_SUFFIXES) {
    const source = `${databasePath}${suffix}`;
    if (!fs.existsSync(source)) {
      continue;
    }
    try {
      if (copiedSidecars.has(suffix)) {
        fs.rmSync(source, { force: true });
      } else {
        fs.renameSync(source, `${backupPath}${suffix}`);
        movedAny = true;
      }
    } catch (error) {
      process.stderr.write(
        `Could not move damaged database file ${source}: ${formatError(error)}\n`,
      );
    }
  }
  return movedAny ? backupPath : undefined;
}

function openWithRecovery(databasePath: string): OpenOutcome {
  const existedBeforeOpen = fs.existsSync(databasePath);
  let pendingBackupPath: string | undefined;
  let copiedSidecars: ReadonlySet<string> = new Set();
  try {
    const opened = openOnDisk(databasePath, () => {
      pendingBackupPath = chooseBackupPath(databasePath);
      copiedSidecars = copySidecarsBeforeClose(databasePath, pendingBackupPath);
    });
    return {
      sqlite: opened.sqlite,
      isEphemeral: false,
      wasDamaged: false,
      writeProblem: opened.writeProblem,
    };
  } catch (error) {
    if (error instanceof NewerDatabaseVersionError) {
      throw error;
    }
    if (isDamagedError(error, existedBeforeOpen)) {
      process.stderr.write(`Recovery database is damaged: ${formatError(error)}\n`);
      const backupPath = pendingBackupPath ?? chooseBackupPath(databasePath);
      const damagedCopyPath = quarantineDamagedDatabase(databasePath, backupPath, copiedSidecars);
      if (!hasNoDatabaseFiles(databasePath)) {
        return {
          sqlite: openInMemory(),
          isEphemeral: true,
          wasDamaged: true,
          damagedCopyPath,
          writeProblem: "Could not move the damaged recovery database out of the way.",
        };
      }
      try {
        const fresh = openOnDisk(databasePath);
        return {
          sqlite: fresh.sqlite,
          isEphemeral: false,
          wasDamaged: true,
          damagedCopyPath,
          writeProblem: fresh.writeProblem,
        };
      } catch (freshError) {
        process.stderr.write(
          `Could not create fresh recovery database: ${formatError(freshError)}\n`,
        );
        return {
          sqlite: openInMemory(),
          isEphemeral: true,
          wasDamaged: true,
          damagedCopyPath,
          writeProblem: formatError(freshError),
        };
      }
    }
    process.stderr.write(`Could not open recovery database: ${formatError(error)}\n`);
    return {
      sqlite: openInMemory(),
      isEphemeral: true,
      wasDamaged: false,
      writeProblem: formatError(error),
    };
  }
}

export class StateDatabase {
  readonly sqlite: DatabaseSync;
  readonly isEphemeral: boolean;
  private readonly wasDamaged: boolean;
  private readonly damagedCopyPath: string | undefined;
  private readonly sweeps: Sweep[] = [];
  private readonly beforeCloseHooks: Array<() => void> = [];
  private readonly recoverySyncHooks: Array<() => boolean> = [];
  private readonly statusListeners = new Set<(status: RecoveryStatus) => void>();
  private readonly sweepTimer: NodeJS.Timeout;
  private writesFailing: boolean;
  private writeProblem: string | undefined;
  private isSyncingRecovery = false;
  private wroteDuringSync = false;
  private recoverySyncDepth = 0;
  private deferredRecoveryWrite = false;

  constructor(databasePath: string) {
    const opened = openWithRecovery(databasePath);
    this.sqlite = opened.sqlite;
    this.isEphemeral = opened.isEphemeral;
    this.wasDamaged = opened.wasDamaged;
    this.damagedCopyPath = opened.damagedCopyPath;
    this.writesFailing = opened.isEphemeral || opened.writeProblem !== undefined;
    this.writeProblem = opened.writeProblem;
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  get status(): RecoveryStatus {
    return {
      isProtected: !this.isEphemeral && !this.writesFailing,
      wasDamaged: this.wasDamaged,
      ...(this.damagedCopyPath === undefined ? {} : { damagedCopyPath: this.damagedCopyPath }),
      ...(this.writeProblem === undefined ? {} : { problem: this.writeProblem }),
    };
  }

  onStatusChange(listener: (status: RecoveryStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  registerRecoverySync(sync: () => boolean): void {
    this.recoverySyncHooks.push(sync);
  }

  recordWriteFailure(error: unknown): void {
    const problem = formatError(error);
    const changed = !this.writesFailing || this.writeProblem !== problem;
    this.writesFailing = true;
    this.writeProblem = problem;
    if (changed) {
      process.stderr.write(`Recovery database write failed: ${problem}\n`);
      this.emitStatus();
    }
  }

  deferRecoverySync<Result>(work: () => Result): Result {
    this.recoverySyncDepth++;
    try {
      return work();
    } finally {
      this.recoverySyncDepth--;
      if (this.recoverySyncDepth === 0 && this.deferredRecoveryWrite) {
        this.deferredRecoveryWrite = false;
        this.recordWriteSuccess();
      }
    }
  }

  recordWriteSuccess(): void {
    if (this.isEphemeral || !this.writesFailing) {
      return;
    }
    if (this.isSyncingRecovery) {
      this.wroteDuringSync = true;
      return;
    }
    if (this.recoverySyncDepth > 0) {
      this.deferredRecoveryWrite = true;
      return;
    }
    this.completeRecoverySync(true);
  }

  tryRecoverWrites(): void {
    if (
      this.isEphemeral ||
      !this.writesFailing ||
      this.isSyncingRecovery ||
      this.recoverySyncDepth > 0
    ) {
      return;
    }
    this.completeRecoverySync(false);
  }

  tryWrite(work: () => boolean | void): boolean {
    try {
      const wrote = work() !== false;
      if (wrote) {
        this.recordWriteSuccess();
      }
      return true;
    } catch (error) {
      this.recordWriteFailure(error);
      return false;
    }
  }

  tryRead<Result>(work: () => Result, fallback: Result): Result {
    try {
      return work();
    } catch (error) {
      process.stderr.write(`Database read failed: ${formatError(error)}\n`);
      return fallback;
    }
  }

  runInTransaction(work: () => void): void {
    runTransaction(this.sqlite, work);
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
        process.stderr.write(`Database sweep "${name}" failed: ${formatError(error)}\n`);
      }
    }
  }

  close(): void {
    clearInterval(this.sweepTimer);
    for (const run of this.beforeCloseHooks) {
      try {
        run();
      } catch (error) {
        process.stderr.write(`Database flush before close failed: ${formatError(error)}\n`);
      }
    }
    closeQuietly(this.sqlite);
  }

  private completeRecoverySync(alreadyWrote: boolean): void {
    this.isSyncingRecovery = true;
    this.wroteDuringSync = alreadyWrote;
    try {
      for (const sync of this.recoverySyncHooks) {
        if (!sync()) {
          return;
        }
      }
      if (!this.wroteDuringSync && !this.probeDatabaseWritable()) {
        return;
      }
      this.writesFailing = false;
      this.writeProblem = undefined;
      this.emitStatus();
    } finally {
      this.isSyncingRecovery = false;
      this.wroteDuringSync = false;
    }
  }

  private probeDatabaseWritable(): boolean {
    try {
      this.runInTransaction(() => {
        this.sqlite
          .prepare(
            `INSERT INTO window_state (key, value) VALUES (:key, :value)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          )
          .run({ key: WRITE_PROBE_KEY, value: "1" });
        this.sqlite
          .prepare("DELETE FROM window_state WHERE key = :key")
          .run({ key: WRITE_PROBE_KEY });
      });
      return true;
    } catch (error) {
      this.recordWriteFailure(error);
      return false;
    }
  }

  private emitStatus(): void {
    const current = this.status;
    for (const listener of this.statusListeners) {
      listener(current);
    }
  }
}
