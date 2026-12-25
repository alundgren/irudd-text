import type { StatementSync } from "node:sqlite";
import {
  RopeText,
  createChangeSet,
  uriAfterMove,
  type DocumentUri,
  type FileMove,
  type LineEnding,
  type Text,
  type TextChange,
} from "@irudd-text/core";
import type { StateDatabase } from "./state-database.ts";

const MAX_EDITS_BEFORE_MERGE = 5_000;
const RECOVERY_FLUSH_DELAY_MS = 100;
const MAX_PENDING_EDITS = 64;

export interface UnsavedRecord {
  readonly uri: DocumentUri;
  readonly unsavedSinceMs: number;
}

export interface PersistedRecoveryBuffer {
  readonly uri: DocumentUri;
  readonly content: string;
  readonly knownFileText: string;
  readonly lineEnding: LineEnding;
  readonly hasBom: boolean;
  readonly dirty: boolean;
  readonly rev: number;
  readonly updatedAtMs: number;
}

export interface RecoveryStoreHooks {
  readonly onWriteFailure?: ((uris: readonly DocumentUri[]) => void) | undefined;
  readonly onWriteSuccess?: ((uris: readonly DocumentUri[]) => void) | undefined;
}

interface RawEditRow {
  readonly rev: number;
  readonly changes: string;
}

interface PendingRecoveryEdit {
  readonly uri: DocumentUri;
  readonly rev: number;
  readonly changes: readonly TextChange[];
}

interface RawBufferRow {
  readonly uri: string;
  readonly content: string;
  readonly last_saved_content: string;
  readonly line_ending: string;
  readonly has_bom: number;
  readonly dirty: number;
  readonly rev: number;
  readonly updated_at_ms: number;
}

const INSERT_EDIT_SQL =
  "INSERT INTO recovery_edits (uri, rev, changes) VALUES (:uri, :rev, :changes)";

const REPLACE_BUFFER_SQL = `
  INSERT INTO recovery_buffers (
    uri, content, last_saved_content, line_ending, has_bom, dirty, rev, updated_at_ms
  )
  VALUES (
    :uri, :content, :knownFileText, :lineEnding, :hasBom, :dirty, :rev, :updatedAtMs
  )
  ON CONFLICT(uri) DO UPDATE SET
    content = excluded.content,
    last_saved_content = excluded.last_saved_content,
    line_ending = excluded.line_ending,
    has_bom = excluded.has_bom,
    dirty = excluded.dirty,
    rev = excluded.rev,
    updated_at_ms = excluded.updated_at_ms
`;

export class RecoveryStore {
  private readonly database: StateDatabase;
  private readonly hooks: RecoveryStoreHooks;
  private readonly lastRecordedRevs = new Map<DocumentUri, number>();
  private readonly staleDeletedUris = new Set<DocumentUri>();
  private readonly knownRecoveryUris = new Set<DocumentUri>();
  private readonly statements = new Map<string, StatementSync>();
  private readonly pendingEdits: PendingRecoveryEdit[] = [];
  private knownUrisLoaded = false;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(database: StateDatabase, hooks: RecoveryStoreHooks = {}) {
    this.database = database;
    this.hooks = hooks;
    this.loadKnownRecoveryUris();
    database.registerSweep("merge recovery edits", () => this.mergePiledUpEdits());
    database.registerBeforeClose(() => this.flushPendingEditsSafely());
  }

  private loadKnownRecoveryUris(): void {
    const rows = this.database.tryRead<readonly { readonly uri: string }[] | undefined>(
      () =>
        this.prepared(
          "SELECT uri FROM recovery_buffers UNION SELECT DISTINCT uri FROM recovery_edits",
        ).all() as unknown as readonly { readonly uri: string }[],
      undefined,
    );
    if (rows !== undefined) {
      for (const row of rows) {
        this.knownRecoveryUris.add(row.uri as DocumentUri);
      }
      this.knownUrisLoaded = true;
    }
  }

  private prepared(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.database.sqlite.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  flushPendingEdits(): void {
    this.clearFlushTimer();
    if (this.pendingEdits.length === 0) {
      return;
    }
    const batch = this.pendingEdits;
    const uris = [...new Set(batch.map((edit) => edit.uri))];
    try {
      const statement = this.prepared(INSERT_EDIT_SQL);
      this.database.runInTransaction(() => {
        for (const edit of batch) {
          statement.run({
            uri: edit.uri,
            rev: edit.rev,
            changes: JSON.stringify(edit.changes),
          });
        }
      });
      this.pendingEdits.length = 0;
      this.hooks.onWriteSuccess?.(uris);
      this.database.recordWriteSuccess();
    } catch (error) {
      for (const uri of uris) {
        this.lastRecordedRevs.delete(uri);
      }
      this.pendingEdits.length = 0;
      this.hooks.onWriteFailure?.(uris);
      this.database.recordWriteFailure(error);
      throw error;
    }
  }

  private flushPendingEditsSafely(): void {
    try {
      this.flushPendingEdits();
    } catch (error) {
      process.stderr.write(`Recovery edit flush failed: ${String(error)}\n`);
    }
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
  }

  private discardPendingEditsFor(uri: DocumentUri): boolean {
    let discarded = false;
    for (let index = this.pendingEdits.length - 1; index >= 0; index--) {
      if (this.pendingEdits[index]!.uri === uri) {
        this.pendingEdits.splice(index, 1);
        discarded = true;
      }
    }
    if (this.pendingEdits.length === 0) {
      this.clearFlushTimer();
    }
    return discarded;
  }

  saveRecoveryBuffer(record: PersistedRecoveryBuffer): void {
    this.discardPendingEditsFor(record.uri);
    this.lastRecordedRevs.delete(record.uri);
    this.knownRecoveryUris.add(record.uri);
    try {
      this.database.runInTransaction(() => {
        this.replaceRecoveryBuffer(record);
        this.deleteRecoveryEdits(record.uri);
      });
      this.staleDeletedUris.delete(record.uri);
      this.lastRecordedRevs.set(record.uri, record.rev);
      this.hooks.onWriteSuccess?.([record.uri]);
      this.database.recordWriteSuccess();
    } catch (error) {
      this.hooks.onWriteFailure?.([record.uri]);
      this.database.recordWriteFailure(error);
      throw error;
    }
  }

  appendRecoveryEdit(uri: DocumentUri, rev: number, changes: readonly TextChange[]): boolean {
    if (this.lastRecordedRevs.get(uri) !== rev - 1) {
      return false;
    }
    this.knownRecoveryUris.add(uri);
    this.pendingEdits.push({ uri, rev, changes });
    this.lastRecordedRevs.set(uri, rev);
    if (this.pendingEdits.length >= MAX_PENDING_EDITS) {
      this.flushPendingEdits();
    } else if (this.flushTimer === undefined) {
      this.flushTimer = setTimeout(() => this.flushPendingEditsSafely(), RECOVERY_FLUSH_DELAY_MS);
      this.flushTimer.unref();
    }
    return true;
  }

  private replaceRecoveryBuffer(record: PersistedRecoveryBuffer): void {
    this.prepared(REPLACE_BUFFER_SQL).run({
      uri: record.uri,
      content: record.content,
      knownFileText: record.knownFileText,
      lineEnding: record.lineEnding,
      hasBom: record.hasBom ? 1 : 0,
      dirty: record.dirty ? 1 : 0,
      rev: record.rev,
      updatedAtMs: record.updatedAtMs,
    });
  }

  getRecoveryBuffer(uri: DocumentUri): PersistedRecoveryBuffer | undefined {
    this.flushPendingEditsSafely();
    if (
      this.staleDeletedUris.has(uri) ||
      (this.knownUrisLoaded && !this.knownRecoveryUris.has(uri))
    ) {
      return undefined;
    }
    return this.database.tryRead(() => {
      const row = this.prepared("SELECT * FROM recovery_buffers WHERE uri = :uri").get({ uri }) as
        | RawBufferRow
        | undefined;
      return row ? this.mapBufferRow(row) : undefined;
    }, undefined);
  }

  listDirtyRecoveryBuffers(): readonly PersistedRecoveryBuffer[] {
    this.flushPendingEditsSafely();
    return this.database.tryRead(() => {
      const rows = this.prepared(
        "SELECT * FROM recovery_buffers WHERE dirty = 1 ORDER BY updated_at_ms ASC",
      ).all() as unknown as RawBufferRow[];
      return rows
        .filter((row) => !this.staleDeletedUris.has(row.uri as DocumentUri))
        .map((row) => this.mapBufferRow(row));
    }, []);
  }

  listUnsavedWork(): readonly UnsavedRecord[] {
    this.flushPendingEditsSafely();
    return this.database.tryRead(() => {
      const rows = this.prepared(
        "SELECT uri, updated_at_ms FROM recovery_buffers WHERE dirty = 1 ORDER BY updated_at_ms ASC",
      ).all() as unknown as Pick<RawBufferRow, "uri" | "updated_at_ms">[];
      return rows
        .filter((row) => !this.staleDeletedUris.has(row.uri as DocumentUri))
        .map((row) => ({
          uri: row.uri as DocumentUri,
          unsavedSinceMs: row.updated_at_ms,
        }));
    }, []);
  }

  markStaleDeleted(uri: DocumentUri): void {
    this.discardPendingEditsFor(uri);
    this.lastRecordedRevs.delete(uri);
    this.staleDeletedUris.add(uri);
  }

  moveRecoveryBuffers(move: FileMove): void {
    this.flushPendingEdits();
    const unsaved = this.listUnsavedWork();
    const moves = unsaved
      .map(({ uri }) => ({ uri, movedUri: uriAfterMove(uri, move) }))
      .filter(({ uri, movedUri }) => movedUri !== uri);
    if (moves.length === 0) {
      return;
    }
    try {
      let movedAny = false;
      this.database.runInTransaction(() => {
        for (const { uri, movedUri } of moves) {
          movedAny = this.moveRecoveryBufferRows(uri, movedUri) || movedAny;
        }
      });
      for (const { uri, movedUri } of moves) {
        const lastRecordedRev = this.lastRecordedRevs.get(uri);
        this.lastRecordedRevs.delete(uri);
        if (lastRecordedRev !== undefined) {
          this.lastRecordedRevs.set(movedUri, lastRecordedRev);
        }
        this.knownRecoveryUris.delete(uri);
        this.knownRecoveryUris.add(movedUri);
        this.staleDeletedUris.delete(movedUri);
      }
      if (movedAny) {
        this.database.recordWriteSuccess();
      }
    } catch (error) {
      this.database.recordWriteFailure(error);
      throw error;
    }
  }

  private moveRecoveryBufferRows(uri: DocumentUri, movedUri: DocumentUri): boolean {
    let changed = this.deleteRows(movedUri);
    for (const table of ["recovery_buffers", "recovery_edits"]) {
      const result = this.prepared(`UPDATE ${table} SET uri = :movedUri WHERE uri = :uri`).run({
        uri,
        movedUri,
      });
      changed = changed || Number(result.changes) > 0;
    }
    return changed;
  }

  deleteRecoveryBuffer(
    uri: DocumentUri,
    options?: { readonly markStaleOnFailure?: boolean | undefined },
  ): void {
    const markStaleOnFailure = options?.markStaleOnFailure ?? true;
    const hadPending = this.discardPendingEditsFor(uri);
    this.lastRecordedRevs.delete(uri);
    if (this.knownUrisLoaded && !this.knownRecoveryUris.has(uri) && !hadPending) {
      this.staleDeletedUris.delete(uri);
      this.hooks.onWriteSuccess?.([uri]);
      return;
    }
    try {
      let deletedAny = false;
      this.database.runInTransaction(() => {
        deletedAny = this.deleteRows(uri);
      });
      this.knownRecoveryUris.delete(uri);
      this.staleDeletedUris.delete(uri);
      this.hooks.onWriteSuccess?.([uri]);
      if (deletedAny) {
        this.database.recordWriteSuccess();
      }
    } catch (error) {
      if (markStaleOnFailure) {
        this.staleDeletedUris.add(uri);
        this.hooks.onWriteFailure?.([uri]);
      }
      this.database.recordWriteFailure(error);
      throw error;
    }
  }

  private deleteRows(uri: DocumentUri): boolean {
    const buffers = this.prepared("DELETE FROM recovery_buffers WHERE uri = :uri").run({ uri });
    const edits = this.deleteRecoveryEdits(uri);
    return Number(buffers.changes) > 0 || edits > 0;
  }

  private mergePiledUpEdits(): void {
    this.flushPendingEdits();
    const rows = this.prepared(
      "SELECT uri FROM recovery_edits GROUP BY uri HAVING count(*) > :maxEdits",
    ).all({ maxEdits: MAX_EDITS_BEFORE_MERGE }) as unknown as { readonly uri: DocumentUri }[];
    for (const { uri } of rows) {
      const merged = this.getRecoveryBuffer(uri);
      if (merged) {
        this.saveRecoveryBuffer(merged);
      }
    }
  }

  private deleteRecoveryEdits(uri: DocumentUri): number {
    return Number(
      this.prepared("DELETE FROM recovery_edits WHERE uri = :uri").run({ uri }).changes,
    );
  }

  private mapBufferRow(row: RawBufferRow): PersistedRecoveryBuffer {
    const edits = this.prepared(
      "SELECT rev, changes FROM recovery_edits WHERE uri = :uri ORDER BY rev ASC",
    ).all({ uri: row.uri }) as unknown as RawEditRow[];
    let text: Text = RopeText.of(row.content);
    for (const edit of edits) {
      text = text.apply(
        createChangeSet(text.length, JSON.parse(edit.changes) as readonly TextChange[]),
      );
    }
    return {
      uri: row.uri as DocumentUri,
      content: text.toString(),
      knownFileText: row.last_saved_content,
      lineEnding: row.line_ending as LineEnding,
      hasBom: row.has_bom === 1,
      dirty: row.dirty === 1,
      rev: edits[edits.length - 1]?.rev ?? row.rev,
      updatedAtMs: row.updated_at_ms,
    };
  }
}
