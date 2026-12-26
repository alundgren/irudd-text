export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE IF NOT EXISTS folders (
    folder_id TEXT PRIMARY KEY,
    root_uri TEXT NOT NULL UNIQUE,
    root_path TEXT NOT NULL,
    opened_at_ms INTEGER NOT NULL,
    expanded_paths TEXT NOT NULL DEFAULT '[]'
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
  `,
  `
  CREATE TABLE IF NOT EXISTS window_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS questions (
    question_id TEXT PRIMARY KEY,
    asked_at_ms INTEGER NOT NULL,
    body TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE recovery_edits_without_rowid (
    uri TEXT NOT NULL,
    rev INTEGER NOT NULL,
    changes TEXT NOT NULL,
    PRIMARY KEY (uri, rev)
  ) WITHOUT ROWID;

  INSERT INTO recovery_edits_without_rowid (uri, rev, changes)
  SELECT uri, rev, changes FROM recovery_edits;

  DROP TABLE recovery_edits;

  ALTER TABLE recovery_edits_without_rowid RENAME TO recovery_edits;
  `,
];
