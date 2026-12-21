import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  RopeText,
  createChangeSet,
  type DocumentUri,
  type LineEnding,
  type Text,
  type TextChange,
} from "@irudd-text/core";
import type { PersistedFolderRecord } from "../ipc/authority-api.ts";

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

interface RawFolderRow {
  readonly folder_id: string;
  readonly root_uri: string;
  readonly root_path: string;
  readonly is_git_repo: number;
  readonly is_worktree: number;
  readonly opened_at_ms: number;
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

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS folders (
  folder_id TEXT PRIMARY KEY,
  root_uri TEXT NOT NULL UNIQUE,
  root_path TEXT NOT NULL,
  is_git_repo INTEGER NOT NULL,
  is_worktree INTEGER NOT NULL,
  opened_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS recovery_buffers (
  uri TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  last_saved_content TEXT NOT NULL,
  line_ending TEXT NOT NULL,
  has_bom INTEGER NOT NULL,
  dirty INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS recovery_edits (
  uri TEXT NOT NULL,
  rev INTEGER NOT NULL,
  changes TEXT NOT NULL,
  PRIMARY KEY (uri, rev)
);
`;

export class RecoveryStore {
  private readonly database: DatabaseSync;
  private readonly lastRecordedRevs = new Map<DocumentUri, number>();

  constructor(databasePath: string) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    this.database.exec("PRAGMA journal_mode = WAL;");
    this.database.exec("PRAGMA synchronous = NORMAL;");
    this.database.exec("PRAGMA busy_timeout = 5000;");
    this.database.exec(SCHEMA_SQL);
  }

  upsertFolder(record: PersistedFolderRecord): void {
    const statement = this.database.prepare(`
      INSERT INTO folders (folder_id, root_uri, root_path, is_git_repo, is_worktree, opened_at_ms)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(root_uri) DO UPDATE SET
        root_path = excluded.root_path,
        is_git_repo = excluded.is_git_repo,
        is_worktree = excluded.is_worktree,
        opened_at_ms = excluded.opened_at_ms
    `);
    statement.run(
      record.folderId,
      record.rootUri,
      record.rootPath,
      record.isGitRepo ? 1 : 0,
      record.isWorktree ? 1 : 0,
      record.openedAtMs,
    );
  }

  getFolderByRootUri(rootUri: DocumentUri): PersistedFolderRecord | undefined {
    const row = this.database.prepare("SELECT * FROM folders WHERE root_uri = ?").get(rootUri) as
      | RawFolderRow
      | undefined;
    return row ? this.mapFolderRow(row) : undefined;
  }

  listFolders(): readonly PersistedFolderRecord[] {
    const rows = this.database
      .prepare("SELECT * FROM folders ORDER BY opened_at_ms ASC")
      .all() as unknown as RawFolderRow[];
    return rows.map((row) => this.mapFolderRow(row));
  }

  saveRecoveryBuffer(record: PersistedRecoveryBuffer): void {
    this.lastRecordedRevs.delete(record.uri);
    this.runInTransaction(() => {
      this.replaceRecoveryBuffer(record);
      this.deleteRecoveryEdits(record.uri);
    });
    this.lastRecordedRevs.set(record.uri, record.rev);
  }

  appendRecoveryEdit(uri: DocumentUri, rev: number, changes: readonly TextChange[]): boolean {
    if (this.lastRecordedRevs.get(uri) !== rev - 1) {
      return false;
    }
    this.database
      .prepare("INSERT INTO recovery_edits (uri, rev, changes) VALUES (?, ?, ?)")
      .run(uri, rev, JSON.stringify(changes));
    this.lastRecordedRevs.set(uri, rev);
    return true;
  }

  private replaceRecoveryBuffer(record: PersistedRecoveryBuffer): void {
    const statement = this.database.prepare(`
      INSERT INTO recovery_buffers (
        uri, content, last_saved_content, line_ending, has_bom, dirty, rev, updated_at_ms
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(uri) DO UPDATE SET
        content = excluded.content,
        last_saved_content = excluded.last_saved_content,
        line_ending = excluded.line_ending,
        has_bom = excluded.has_bom,
        dirty = excluded.dirty,
        rev = excluded.rev,
        updated_at_ms = excluded.updated_at_ms
    `);
    statement.run(
      record.uri,
      record.content,
      record.knownFileText,
      record.lineEnding,
      record.hasBom ? 1 : 0,
      record.dirty ? 1 : 0,
      record.rev,
      record.updatedAtMs,
    );
  }

  getRecoveryBuffer(uri: DocumentUri): PersistedRecoveryBuffer | undefined {
    const row = this.database.prepare("SELECT * FROM recovery_buffers WHERE uri = ?").get(uri) as
      | RawBufferRow
      | undefined;
    return row ? this.mapBufferRow(row) : undefined;
  }

  listDirtyRecoveryBuffers(): readonly PersistedRecoveryBuffer[] {
    const rows = this.database
      .prepare("SELECT * FROM recovery_buffers WHERE dirty = 1 ORDER BY updated_at_ms ASC")
      .all() as unknown as RawBufferRow[];
    return rows.map((row) => this.mapBufferRow(row));
  }

  deleteRecoveryBuffer(uri: DocumentUri): void {
    this.lastRecordedRevs.delete(uri);
    this.runInTransaction(() => {
      this.database.prepare("DELETE FROM recovery_buffers WHERE uri = ?").run(uri);
      this.deleteRecoveryEdits(uri);
    });
  }

  close(): void {
    this.database.close();
  }

  private deleteRecoveryEdits(uri: DocumentUri): void {
    this.database.prepare("DELETE FROM recovery_edits WHERE uri = ?").run(uri);
  }

  private runInTransaction(work: () => void): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private mapFolderRow(row: RawFolderRow): PersistedFolderRecord {
    return {
      folderId: row.folder_id,
      rootUri: row.root_uri as DocumentUri,
      rootPath: row.root_path,
      isGitRepo: row.is_git_repo === 1,
      isWorktree: row.is_worktree === 1,
      openedAtMs: row.opened_at_ms,
    };
  }

  private mapBufferRow(row: RawBufferRow): PersistedRecoveryBuffer {
    const edits = this.database
      .prepare("SELECT rev, changes FROM recovery_edits WHERE uri = ? ORDER BY rev ASC")
      .all(row.uri) as unknown as RawEditRow[];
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
