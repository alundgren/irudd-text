import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DocumentUri, SaveLineEnding } from "@irudd-text/core";

export interface PersistedFolderRecord {
  readonly folderId: string;
  readonly rootUri: DocumentUri;
  readonly rootPath: string;
  readonly isGitRepo: boolean;
  readonly isWorktree: boolean;
  readonly openedAtMs: number;
}

export interface PersistedRecoveryBuffer {
  readonly uri: DocumentUri;
  readonly content: string;
  readonly knownFileText: string;
  readonly lineEnding: SaveLineEnding;
  readonly hasBom: boolean;
  readonly rev: number;
  readonly updatedAtMs: number;
}

export type RecoveredBuffer = Omit<PersistedRecoveryBuffer, "lineEnding"> & {
  readonly lineEnding: SaveLineEnding | undefined;
};

function lineEndingOfRow(stored: string): SaveLineEnding | undefined {
  return stored === "crlf" || stored === "lf" ? stored : undefined;
}

interface RawFolderRow {
  readonly folder_id: string;
  readonly root_uri: string;
  readonly root_path: string;
  readonly is_git_repo: number;
  readonly is_worktree: number;
  readonly opened_at_ms: number;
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

const DIRTY_BUFFER_FLAG = 1;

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
`;

export class RecoveryStore {
  private readonly database: DatabaseSync;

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
      DIRTY_BUFFER_FLAG,
      record.rev,
      record.updatedAtMs,
    );
  }

  getRecoveryBuffer(uri: DocumentUri): RecoveredBuffer | undefined {
    const row = this.database.prepare("SELECT * FROM recovery_buffers WHERE uri = ?").get(uri) as
      | RawBufferRow
      | undefined;
    return row ? this.mapBufferRow(row) : undefined;
  }

  listRecoveryBuffers(): readonly RecoveredBuffer[] {
    const rows = this.database
      .prepare("SELECT * FROM recovery_buffers ORDER BY updated_at_ms ASC")
      .all() as unknown as RawBufferRow[];
    return rows.map((row) => this.mapBufferRow(row));
  }

  deleteRecoveryBuffer(uri: DocumentUri): void {
    this.database.prepare("DELETE FROM recovery_buffers WHERE uri = ?").run(uri);
  }

  close(): void {
    this.database.close();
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

  private mapBufferRow(row: RawBufferRow): RecoveredBuffer {
    return {
      uri: row.uri as DocumentUri,
      content: row.content,
      knownFileText: row.last_saved_content,
      lineEnding: lineEndingOfRow(row.line_ending),
      hasBom: row.has_bom === 1,
      rev: row.rev,
      updatedAtMs: row.updated_at_ms,
    };
  }
}
