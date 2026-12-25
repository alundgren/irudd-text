import type { DocumentUri } from "@irudd-text/core";
import type { PersistedFolderRecord } from "../ipc/authority-api.ts";
import type { StateDatabase } from "./state-database.ts";

interface RawFolderRow {
  readonly folder_id: string;
  readonly root_uri: string;
  readonly root_path: string;
  readonly opened_at_ms: number;
}

function mapFolderRow(row: RawFolderRow): PersistedFolderRecord {
  return {
    folderId: row.folder_id,
    rootUri: row.root_uri as DocumentUri,
    rootPath: row.root_path,
    openedAtMs: row.opened_at_ms,
  };
}

export class FolderStore {
  private readonly database: StateDatabase;

  constructor(database: StateDatabase) {
    this.database = database;
  }

  upsertFolder(record: PersistedFolderRecord): boolean {
    return this.database.tryWrite(() => {
      const statement = this.database.sqlite.prepare(`
        INSERT INTO folders (folder_id, root_uri, root_path, opened_at_ms)
        VALUES (:folderId, :rootUri, :rootPath, :openedAtMs)
        ON CONFLICT(root_uri) DO UPDATE SET
          root_path = excluded.root_path,
          opened_at_ms = excluded.opened_at_ms
      `);
      statement.run({
        folderId: record.folderId,
        rootUri: record.rootUri,
        rootPath: record.rootPath,
        openedAtMs: record.openedAtMs,
      });
    });
  }

  moveFolder({ folderId, rootUri, rootPath }: PersistedFolderRecord): boolean {
    return this.database.tryWrite(() => {
      const deleted = this.database.sqlite
        .prepare("DELETE FROM folders WHERE root_uri = :rootUri AND folder_id <> :folderId")
        .run({ rootUri, folderId });
      const updated = this.database.sqlite
        .prepare(
          "UPDATE folders SET root_uri = :rootUri, root_path = :rootPath WHERE folder_id = :folderId",
        )
        .run({ folderId, rootUri, rootPath });
      return Number(deleted.changes) > 0 || Number(updated.changes) > 0;
    });
  }

  getFolderByRootUri(rootUri: DocumentUri): PersistedFolderRecord | undefined {
    return this.database.tryRead(() => {
      const row = this.database.sqlite
        .prepare(
          "SELECT folder_id, root_uri, root_path, opened_at_ms FROM folders WHERE root_uri = :rootUri",
        )
        .get({ rootUri }) as RawFolderRow | undefined;
      return row ? mapFolderRow(row) : undefined;
    }, undefined);
  }

  readExpandedPaths(folderId: string): readonly string[] {
    return this.database.tryRead(() => {
      const row = this.database.sqlite
        .prepare("SELECT expanded_paths FROM folders WHERE folder_id = :folderId")
        .get({ folderId }) as { readonly expanded_paths: string } | undefined;
      return row ? (JSON.parse(row.expanded_paths) as readonly string[]) : [];
    }, []);
  }

  saveExpandedPaths(folderId: string, expandedPaths: readonly string[]): boolean {
    return this.database.tryWrite(() => {
      const result = this.database.sqlite
        .prepare("UPDATE folders SET expanded_paths = :expandedPaths WHERE folder_id = :folderId")
        .run({ folderId, expandedPaths: JSON.stringify(expandedPaths) });
      return Number(result.changes) > 0;
    });
  }

  listFolders(): readonly PersistedFolderRecord[] {
    return this.database.tryRead(() => {
      const rows = this.database.sqlite
        .prepare(
          "SELECT folder_id, root_uri, root_path, opened_at_ms FROM folders ORDER BY opened_at_ms ASC",
        )
        .all() as unknown as RawFolderRow[];
      return rows.map(mapFolderRow);
    }, []);
  }
}
