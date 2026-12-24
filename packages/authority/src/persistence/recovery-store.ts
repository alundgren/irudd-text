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

interface RawEditRow {
  readonly rev: number;
  readonly changes: string;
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

export class RecoveryStore {
  private readonly database: StateDatabase;
  private readonly lastRecordedRevs = new Map<DocumentUri, number>();

  constructor(database: StateDatabase) {
    this.database = database;
    database.registerSweep("merge recovery edits", () => this.mergePiledUpEdits());
  }

  saveRecoveryBuffer(record: PersistedRecoveryBuffer): void {
    this.lastRecordedRevs.delete(record.uri);
    this.database.runInTransaction(() => {
      this.replaceRecoveryBuffer(record);
      this.deleteRecoveryEdits(record.uri);
    });
    this.lastRecordedRevs.set(record.uri, record.rev);
  }

  appendRecoveryEdit(uri: DocumentUri, rev: number, changes: readonly TextChange[]): boolean {
    if (this.lastRecordedRevs.get(uri) !== rev - 1) {
      return false;
    }
    this.database.sqlite
      .prepare("INSERT INTO recovery_edits (uri, rev, changes) VALUES (:uri, :rev, :changes)")
      .run({ uri, rev, changes: JSON.stringify(changes) });
    this.lastRecordedRevs.set(uri, rev);
    return true;
  }

  private replaceRecoveryBuffer(record: PersistedRecoveryBuffer): void {
    const statement = this.database.sqlite.prepare(`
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
    `);
    statement.run({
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
    const row = this.database.sqlite
      .prepare("SELECT * FROM recovery_buffers WHERE uri = :uri")
      .get({ uri }) as RawBufferRow | undefined;
    return row ? this.mapBufferRow(row) : undefined;
  }

  listDirtyRecoveryBuffers(): readonly PersistedRecoveryBuffer[] {
    const rows = this.database.sqlite
      .prepare("SELECT * FROM recovery_buffers WHERE dirty = 1 ORDER BY updated_at_ms ASC")
      .all() as unknown as RawBufferRow[];
    return rows.map((row) => this.mapBufferRow(row));
  }

  listUnsavedWork(): readonly UnsavedRecord[] {
    const rows = this.database.sqlite
      .prepare(
        "SELECT uri, updated_at_ms FROM recovery_buffers WHERE dirty = 1 ORDER BY updated_at_ms ASC",
      )
      .all() as unknown as Pick<RawBufferRow, "uri" | "updated_at_ms">[];
    return rows.map((row) => ({
      uri: row.uri as DocumentUri,
      unsavedSinceMs: row.updated_at_ms,
    }));
  }

  moveRecoveryBuffers(move: FileMove): void {
    this.database.runInTransaction(() => {
      for (const { uri } of this.listUnsavedWork()) {
        const movedUri = uriAfterMove(uri, move);
        if (movedUri !== uri) {
          this.moveRecoveryBuffer(uri, movedUri);
        }
      }
    });
  }

  private moveRecoveryBuffer(uri: DocumentUri, movedUri: DocumentUri): void {
    this.deleteRows(movedUri);
    for (const table of ["recovery_buffers", "recovery_edits"]) {
      this.database.sqlite
        .prepare(`UPDATE ${table} SET uri = :movedUri WHERE uri = :uri`)
        .run({ uri, movedUri });
    }
    const lastRecordedRev = this.lastRecordedRevs.get(uri);
    this.lastRecordedRevs.delete(uri);
    if (lastRecordedRev !== undefined) {
      this.lastRecordedRevs.set(movedUri, lastRecordedRev);
    }
  }

  deleteRecoveryBuffer(uri: DocumentUri): void {
    this.lastRecordedRevs.delete(uri);
    this.database.runInTransaction(() => this.deleteRows(uri));
  }

  private deleteRows(uri: DocumentUri): void {
    this.database.sqlite.prepare("DELETE FROM recovery_buffers WHERE uri = :uri").run({ uri });
    this.deleteRecoveryEdits(uri);
  }

  private mergePiledUpEdits(): void {
    const rows = this.database.sqlite
      .prepare("SELECT uri FROM recovery_edits GROUP BY uri HAVING count(*) > :maxEdits")
      .all({ maxEdits: MAX_EDITS_BEFORE_MERGE }) as unknown as { readonly uri: DocumentUri }[];
    for (const { uri } of rows) {
      const merged = this.getRecoveryBuffer(uri);
      if (merged) {
        this.saveRecoveryBuffer(merged);
      }
    }
  }

  private deleteRecoveryEdits(uri: DocumentUri): void {
    this.database.sqlite.prepare("DELETE FROM recovery_edits WHERE uri = :uri").run({ uri });
  }

  private mapBufferRow(row: RawBufferRow): PersistedRecoveryBuffer {
    const edits = this.database.sqlite
      .prepare("SELECT rev, changes FROM recovery_edits WHERE uri = :uri ORDER BY rev ASC")
      .all({ uri: row.uri }) as unknown as RawEditRow[];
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
