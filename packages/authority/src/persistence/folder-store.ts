import type { DocumentUri } from "@irudd-text/core";
import type { PersistedFolderRecord } from "../ipc/authority-api.ts";
import type { StateDatabase } from "./state-database.ts";

interface RawFolderRow {
  readonly folder_id: string;
  readonly root_uri: string;
  readonly root_path: string;
  readonly is_git_repo: number;
  readonly is_worktree: number;
  readonly opened_at_ms: number;
}

function mapFolderRow(row: RawFolderRow): PersistedFolderRecord {
  return {
    folderId: row.folder_id,
    rootUri: row.root_uri as DocumentUri,
    rootPath: row.root_path,
    isGitRepo: row.is_git_repo === 1,
    isWorktree: row.is_worktree === 1,
    openedAtMs: row.opened_at_ms,
  };
}

export class FolderStore {
  private readonly database: StateDatabase;

  constructor(database: StateDatabase) {
    this.database = database;
  }

  upsertFolder(record: PersistedFolderRecord): void {
    const statement = this.database.sqlite.prepare(`
      INSERT INTO folders (folder_id, root_uri, root_path, is_git_repo, is_worktree, opened_at_ms)
      VALUES (:folderId, :rootUri, :rootPath, :isGitRepo, :isWorktree, :openedAtMs)
      ON CONFLICT(root_uri) DO UPDATE SET
        root_path = excluded.root_path,
        is_git_repo = excluded.is_git_repo,
        is_worktree = excluded.is_worktree,
        opened_at_ms = excluded.opened_at_ms
    `);
    statement.run({
      folderId: record.folderId,
      rootUri: record.rootUri,
      rootPath: record.rootPath,
      isGitRepo: record.isGitRepo ? 1 : 0,
      isWorktree: record.isWorktree ? 1 : 0,
      openedAtMs: record.openedAtMs,
    });
  }

  getFolderByRootUri(rootUri: DocumentUri): PersistedFolderRecord | undefined {
    const row = this.database.sqlite
      .prepare("SELECT * FROM folders WHERE root_uri = :rootUri")
      .get({ rootUri }) as RawFolderRow | undefined;
    return row ? mapFolderRow(row) : undefined;
  }

  listFolders(): readonly PersistedFolderRecord[] {
    const rows = this.database.sqlite
      .prepare("SELECT * FROM folders ORDER BY opened_at_ms ASC")
      .all() as unknown as RawFolderRow[];
    return rows.map(mapFolderRow);
  }
}
