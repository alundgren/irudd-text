import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { HUMAN_ACTOR_ID } from "@irudd-text/core";
import {
  AuthorityService,
  RecoveryStore,
  StateDatabase,
  filePathToDocumentUri,
  nodeDiskFiles,
  resolveLocalIpcEndpoint,
  startAuthorityIpcServer,
  type AuthorityEvent,
} from "@irudd-text/authority";
import { DeskStore } from "../packages/authority/src/persistence/desk-store.ts";
import { FolderStore } from "../packages/authority/src/persistence/folder-store.ts";
import {
  callTool,
  createInMemoryStdioMcpClient,
} from "../simulation/fakes/in-memory-mcp-client.ts";
import { changeUntilSeen } from "../simulation/fakes/outside-changes.ts";

let root: string;
let stateDir: string;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-unsaved-")));
  stateDir = path.join(root, "state");
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function withAuthority<Result>(
  use: (authority: AuthorityService) => Promise<Result>,
): Promise<Result> {
  const authority = new AuthorityService({ stateDir });
  try {
    return await use(authority);
  } finally {
    await authority.close();
  }
}

async function leaveUnsavedWork(filePath: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, "on disk\n", "utf8");
  await withAuthority(async (authority) => {
    const opened = await authority.openFile(filePath);
    for (const [index, letter] of ["a", "b", "c"].entries()) {
      authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev + index,
        changes: [{ from: index, to: index, insert: letter }],
      });
    }
  });
}

describe("unsaved work after a restart", () => {
  it("lists files with unsaved work and says which are open", async () => {
    const filePath = path.join(root, "notes.txt");
    await leaveUnsavedWork(filePath);

    await withAuthority(async (authority) => {
      const [work, ...others] = authority.listUnsavedWork();
      expect(others).toEqual([]);
      expect(work?.uri.endsWith("/notes.txt")).toBe(true);
      expect(work?.isOpen).toBe(false);

      const { uri } = await authority.openFile(filePath);
      expect(authority.listUnsavedWork()).toMatchObject([{ uri, isOpen: true }]);
      authority.leaveBuffer(uri);
      expect(authority.listUnsavedWork()).toMatchObject([{ uri, isOpen: true }]);
      await authority.saveBuffer(uri);
      expect(authority.listUnsavedWork()).toEqual([]);
    });
  });

  it("shows the text just saved, not older unsaved work for the same path", async () => {
    const filePath = path.join(root, "notes.txt");
    await leaveUnsavedWork(filePath);

    await withAuthority(async (authority) => {
      const { uri } = authority.createUntitled("brand new\n");
      const saved = await authority.saveUntitledAs(uri, filePath);
      expect(saved).toMatchObject({ recoveredFromStore: false, dirty: false });
      expect(authority.getBufferSnapshot(saved.uri)?.content).toBe("brand new\n");
      expect(authority.getEditorState().buffers.map((buffer) => buffer.uri)).toEqual([saved.uri]);
    });
  });

  it("keeps undo when a new file gets its name", async () => {
    await withAuthority(async (authority) => {
      const { uri, loadId, rev } = authority.createUntitled("one\n");
      const edits = [{ kind: "match" as const, oldText: "one", newText: "two" }];
      authority.editBuffer({ uri, loadId, baseRev: rev, edits, actorId: "agent:a" });
      const saved = await authority.saveUntitledAs(uri, path.join(root, "named.txt"));
      authority.undo(saved.uri, "agent:a");
      expect(authority.getBufferSnapshot(saved.uri)?.content).toBe("one\n");
    });
  });

  it("keeps a new file open when its chosen path is opened while it is being written", async () => {
    const filePath = path.join(root, "notes.txt");
    await leaveUnsavedWork(filePath);
    let whileWriting: () => Promise<unknown> = () => Promise.resolve();
    const authority = new AuthorityService({
      stateDir,
      diskFiles: {
        ...nodeDiskFiles,
        replaceContent: (target, content) =>
          Effect.promise(() => whileWriting()).pipe(
            Effect.andThen(nodeDiskFiles.replaceContent(target, content)),
          ),
      },
    });
    try {
      whileWriting = () => authority.openFile(filePath);
      const { uri } = authority.createUntitled("brand new\n");
      await expect(authority.saveUntitledAs(uri, filePath)).rejects.toThrow("already open");
      expect(authority.getBufferSnapshot(uri)?.content).toBe("brand new\n");
    } finally {
      await authority.close();
    }
  });

  it.each(["the file", "its folder"])("opens and saves the text when %s is gone", async (gone) => {
    const filePath = path.join(root, "folder", "notes.txt");
    await leaveUnsavedWork(filePath);
    await fs.rm(gone === "the file" ? filePath : path.dirname(filePath), { recursive: true });

    await withAuthority(async (authority) => {
      const uri = authority.listUnsavedWork()[0]!.uri;
      const opened = await authority.openFile(uri);
      expect(opened).toMatchObject({ recoveredFromStore: true, dirty: true, readOnly: false });
      expect(authority.getBufferSnapshot(uri)?.content).toBe("abcon disk\n");

      expect(await authority.saveBuffer(uri)).toMatchObject({ saved: true });
      expect(await fs.readFile(filePath, "utf8")).toBe("abcon disk\n");

      await changeUntilSeen(
        () => fs.writeFile(filePath, "changed outside\n", "utf8"),
        () => authority.getBufferSnapshot(uri)?.content === "changed outside\n",
      );
    });
    await withAuthority(async (authority) => {
      expect(authority.listUnsavedWork()).toEqual([]);
    });
  });

  it("keeps the text of a missing file when it is edited back to what was saved", async () => {
    const filePath = path.join(root, "notes.txt");
    await leaveUnsavedWork(filePath);
    await fs.rm(filePath);

    await withAuthority(async (authority) => {
      const { uri, rev } = await authority.openFile(filePath);
      authority.applyRawChanges({
        uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: rev,
        changes: [{ from: 0, to: 3, insert: "" }],
      });
      expect(authority.getBufferSnapshot(uri)).toMatchObject({
        content: "on disk\n",
        summary: { dirty: true },
      });
    });
    await withAuthority(async (authority) => {
      const { uri } = await authority.openFile(filePath);
      expect(authority.getBufferSnapshot(uri)?.content).toBe("on disk\n");
    });
  });

  it("follows a file whose folder came back with other text", async () => {
    const filePath = path.join(root, "folder", "notes.txt");
    await leaveUnsavedWork(filePath);
    await fs.rm(path.dirname(filePath), { recursive: true });

    await withAuthority(async (authority) => {
      const { uri } = await authority.openFile(filePath);
      await fs.mkdir(path.dirname(filePath));
      await fs.writeFile(filePath, "came back\n", "utf8");
      expect(await authority.saveBuffer(uri)).toMatchObject({ saved: false, conflict: true });
      await authority.resolveDiskConflict(uri, "reload_disk");

      await changeUntilSeen(
        () => fs.writeFile(filePath, "changed outside\n", "utf8"),
        () => authority.getBufferSnapshot(uri)?.content === "changed outside\n",
      );
    });
  });

  it("still fails to open a missing file that has no unsaved work", async () => {
    await withAuthority(async (authority) => {
      await expect(authority.openFile(path.join(root, "never", "was.txt"))).rejects.toThrow(
        "ENOENT",
      );
    });
  });

  it("forgets discarded work, but refuses while the file is open", async () => {
    const filePath = path.join(root, "notes.txt");
    await leaveUnsavedWork(filePath);

    await withAuthority(async (authority) => {
      const { uri } = await authority.openFile(filePath);
      expect(() => authority.discardUnsavedWork(uri)).toThrow("open");
    });
    await withAuthority(async (authority) => {
      authority.discardUnsavedWork(authority.listUnsavedWork()[0]!.uri);
      expect(authority.listUnsavedWork()).toEqual([]);
      const opened = await authority.openFile(filePath);
      expect(opened).toMatchObject({ recoveredFromStore: false, dirty: false });
    });
  });
});

interface Gate {
  readonly reached: Promise<void>;
  readonly open: () => void;
  readonly pass: () => Promise<void>;
}

function createGate(): Gate {
  let markReached = (): void => undefined;
  let open = (): void => undefined;
  const reached = new Promise<void>((resolve) => (markReached = resolve));
  const opened = new Promise<void>((resolve) => (open = resolve));
  return {
    reached,
    open: () => open(),
    pass: () => {
      markReached();
      return opened;
    },
  };
}

describe("closing the authority", () => {
  async function openWithEdit(authority: AuthorityService, filePath: string) {
    await fs.writeFile(filePath, "on disk\n", "utf8");
    const { uri, rev } = await authority.openFile(filePath);
    authority.applyRawChanges({
      uri,
      actorId: HUMAN_ACTOR_ID,
      baseRev: rev,
      changes: [{ from: 0, to: 0, insert: "saved " }],
    });
    return uri;
  }

  it("finishes a save that is already writing", async () => {
    const filePath = path.join(root, "notes.txt");
    const write = createGate();
    const authority = new AuthorityService({
      stateDir,
      enableDiskWatcher: false,
      diskFiles: {
        ...nodeDiskFiles,
        replaceContent: (target, serialized) =>
          Effect.promise(write.pass).pipe(
            Effect.andThen(nodeDiskFiles.replaceContent(target, serialized)),
          ),
      },
    });
    const uri = await openWithEdit(authority, filePath);
    const saving = authority.saveBuffer(uri).catch(() => undefined);
    await write.reached;
    const closing = authority.close();
    write.open();
    await Promise.all([saving, closing]);

    expect(await fs.readFile(filePath, "utf8")).toBe("saved on disk\n");
    expect(await fs.readdir(root)).toEqual(["notes.txt", "state"]);
    await withAuthority(async (reopened) => {
      expect(reopened.listUnsavedWork()).toEqual([]);
    });
  });

  it("starts no new write while it waits for another one", async () => {
    const checked = path.join(root, "checked.txt");
    const written = path.join(root, "written.txt");
    const check = createGate();
    const write = createGate();
    let holdCheck = false;
    const authority = new AuthorityService({
      stateDir,
      enableDiskWatcher: false,
      diskFiles: {
        readBytes: (target) =>
          Effect.promise(async () => {
            if (holdCheck && target === checked) {
              await check.pass();
            }
          }).pipe(Effect.andThen(nodeDiskFiles.readBytes(target))),
        replaceContent: (target, serialized) =>
          Effect.promise(async () => {
            if (target === written) {
              await write.pass();
            }
          }).pipe(Effect.andThen(nodeDiskFiles.replaceContent(target, serialized))),
      },
    });
    const checkedUri = await openWithEdit(authority, checked);
    const writtenUri = await openWithEdit(authority, written);
    holdCheck = true;
    const saves = [checkedUri, writtenUri].map((uri) =>
      authority.saveBuffer(uri).catch(() => undefined),
    );
    await Promise.all([check.reached, write.reached]);
    const closing = authority.close();
    check.open();
    await saves[0];
    write.open();
    await Promise.all([...saves, closing]);

    expect(await fs.readFile(checked, "utf8")).toBe("on disk\n");
    expect(await fs.readFile(written, "utf8")).toBe("saved on disk\n");
  });

  it("writes nothing when asked to save afterwards", async () => {
    const filePath = path.join(root, "notes.txt");
    const authority = new AuthorityService({ stateDir });
    const uri = await openWithEdit(authority, filePath);
    await authority.close();

    await expect(authority.saveBuffer(uri, { force: true })).rejects.toThrow();
    expect(await fs.readFile(filePath, "utf8")).toBe("on disk\n");
  });

  it("stops watching open files", async () => {
    const filePath = path.join(root, "notes.txt");
    let watching = 0;
    const authority = new AuthorityService({
      stateDir,
      watchFile: () => {
        watching++;
        return () => watching--;
      },
    });
    await openWithEdit(authority, filePath);
    expect(watching).toBe(1);
    await authority.close();
    expect(watching).toBe(0);
  });
});

describe("saving", () => {
  it("leaves the file alone when the new text could not be fully written", async () => {
    const filePath = path.join(root, "notes.txt");
    await fs.writeFile(filePath, "on disk\n", "utf8");
    const openHandle = fs.open.bind(fs);
    const open = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await openHandle(...args);
      const closeHandle = handle.close.bind(handle);
      handle.close = async () => {
        await closeHandle();
        throw new Error("close failed");
      };
      return handle;
    });
    try {
      await expect(
        Effect.runPromise(nodeDiskFiles.replaceContent(filePath, "new text\n")),
      ).rejects.toThrow("close failed");
    } finally {
      open.mockRestore();
    }
    expect(await fs.readFile(filePath, "utf8")).toBe("on disk\n");
    expect(await fs.readdir(root)).toEqual(["notes.txt"]);
  });
});

describe("discarding while the file is being opened", () => {
  it("refuses, and the unsaved text is shown", async () => {
    const filePath = path.join(root, "notes.txt");
    await leaveUnsavedWork(filePath);
    await withAuthority(async (authority) => {
      const { uri } = authority.listUnsavedWork()[0]!;
      const opening = authority.openFile(filePath);
      expect(authority.listUnsavedWork()).toMatchObject([{ uri, isOpen: true }]);
      expect(() => authority.discardUnsavedWork(uri)).toThrow("open");
      await opening;
      expect(authority.getBufferSnapshot(uri)?.content).toBe("abcon disk\n");
    });
  });

  it.runIf(process.platform === "win32")("finds the work under another spelling", async () => {
    await leaveUnsavedWork(path.join(root, "notes.txt"));
    await withAuthority(async (authority) => {
      const { uri } = authority.listUnsavedWork()[0]!;
      authority.discardUnsavedWork(
        uri.replace(/^file:\/\/\/(\w)/, (start) => start.toLowerCase()) as typeof uri,
      );
      expect(authority.listUnsavedWork()).toEqual([]);
    });
  });
});

describe("state database", () => {
  const databasePath = (): string => path.join(stateDir, "authority.sqlite");

  it("keeps the data of a database made before versions existed", async () => {
    const filePath = path.join(root, "notes.txt");
    await leaveUnsavedWork(filePath);
    const raw = new DatabaseSync(databasePath());
    raw.exec("PRAGMA user_version = 0");
    raw.close();

    await withAuthority(async (authority) => {
      const opened = await authority.openFile(filePath);
      expect(opened.recoveredFromStore).toBe(true);
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("abcon disk\n");
    });
  });

  it("upgrades a user_version 2 database with rowid recovery_edits to WITHOUT ROWID without losing edits", async () => {
    const filePath = path.join(root, "legacy-v2.txt");
    await fs.writeFile(filePath, "on disk\n", "utf8");
    await fs.mkdir(stateDir, { recursive: true });
    const raw = new DatabaseSync(databasePath());
    raw.exec(`
      CREATE TABLE folders (
        folder_id TEXT PRIMARY KEY,
        root_uri TEXT NOT NULL UNIQUE,
        root_path TEXT NOT NULL,
        opened_at_ms INTEGER NOT NULL,
        expanded_paths TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE recovery_buffers (
        uri TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        last_saved_content TEXT NOT NULL,
        line_ending TEXT NOT NULL,
        has_bom INTEGER NOT NULL,
        dirty INTEGER NOT NULL,
        rev INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE recovery_edits (
        uri TEXT NOT NULL,
        rev INTEGER NOT NULL,
        changes TEXT NOT NULL,
        PRIMARY KEY (uri, rev)
      );
      CREATE TABLE window_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE questions (question_id TEXT PRIMARY KEY, asked_at_ms INTEGER NOT NULL, body TEXT NOT NULL);
      PRAGMA user_version = 2;
    `);
    const fileUri = filePathToDocumentUri(filePath);
    raw
      .prepare(
        `INSERT INTO recovery_buffers
          (uri, content, last_saved_content, line_ending, has_bom, dirty, rev, updated_at_ms)
         VALUES (:uri, :content, :lastSaved, :lineEnding, :hasBom, :dirty, :rev, :updatedAtMs)`,
      )
      .run({
        uri: fileUri,
        content: "on disk\n",
        lastSaved: "on disk\n",
        lineEnding: "\n",
        hasBom: 0,
        dirty: 1,
        rev: 0,
        updatedAtMs: Date.now(),
      });
    raw
      .prepare("INSERT INTO recovery_edits (uri, rev, changes) VALUES (:uri, :rev, :changes)")
      .run({
        uri: fileUri,
        rev: 1,
        changes: JSON.stringify([{ from: 0, to: 0, insert: "saved-" }]),
      });
    raw.close();

    await withAuthority(async (authority) => {
      const opened = await authority.openFile(filePath);
      expect(opened.recoveredFromStore).toBe(true);
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("saved-on disk\n");
    });
    const upgraded = new DatabaseSync(databasePath());
    expect(upgraded.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
    const schema = upgraded
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'recovery_edits'")
      .get() as { readonly sql: string };
    expect(schema.sql).toContain("WITHOUT ROWID");
    upgraded.close();
  });

  it("refuses a database from a newer version without changing it", async () => {
    await leaveUnsavedWork(path.join(root, "notes.txt"));
    const raw = new DatabaseSync(databasePath());
    raw.exec("PRAGMA user_version = 9999");
    raw.close();

    expect(() => new AuthorityService({ stateDir })).toThrow("newer version");
    const filesInStateDir = await fs.readdir(stateDir);
    expect(filesInStateDir.filter((name) => name.includes(".damaged-"))).toEqual([]);
    const after = new DatabaseSync(databasePath());
    expect(after.prepare("PRAGMA user_version").get()).toEqual({ user_version: 9999 });
    expect(after.prepare("SELECT count(*) AS rows FROM recovery_edits").get()).toEqual({ rows: 2 });
    after.close();
  });

  it("recognizes a newer database even while the newer app is writing", () => {
    const newer = new StateDatabase(databasePath());
    newer.sqlite.exec("PRAGMA user_version = 9999; BEGIN IMMEDIATE;");
    expect(() => new StateDatabase(databasePath())).toThrow("newer version");
    newer.sqlite.exec("ROLLBACK");
    newer.close();
  });

  it("merges piled-up edits in a sweep and keeps recording after it", () => {
    const uri = "file:///workspace/long-session.txt";
    const database = new StateDatabase(databasePath());
    const store = new RecoveryStore(database);
    const countEdits = (): unknown =>
      database.sqlite.prepare("SELECT count(*) AS rows FROM recovery_edits").get();
    store.saveRecoveryBuffer({
      uri,
      content: "",
      knownFileText: "saved\n",
      lineEnding: "lf",
      hasBom: false,
      dirty: true,
      rev: 0,
      updatedAtMs: 1,
    });
    const edits = 5_001;
    for (let rev = 1; rev <= edits; rev++) {
      store.appendRecoveryEdit(uri, rev, [{ from: rev - 1, to: rev - 1, insert: "x" }]);
    }

    database.sweep();
    expect(countEdits()).toEqual({ rows: 0 });
    expect(store.appendRecoveryEdit(uri, edits + 1, [{ from: 0, to: 0, insert: "y" }])).toBe(true);
    expect(store.getRecoveryBuffer(uri)).toMatchObject({
      content: `y${"x".repeat(edits)}`,
      knownFileText: "saved\n",
      rev: edits + 1,
    });
    database.close();
  });

  it("forgets revision tracking after a failed batched flush so the next edit saves a full snapshot", () => {
    const uri = "file:///workspace/failed-flush.txt";
    const database = new StateDatabase(databasePath());
    const store = new RecoveryStore(database);
    store.saveRecoveryBuffer({
      uri,
      content: "a",
      knownFileText: "",
      lineEnding: "lf",
      hasBom: false,
      dirty: true,
      rev: 1,
      updatedAtMs: 1,
    });
    expect(store.appendRecoveryEdit(uri, 2, [{ from: 1, to: 1, insert: "b" }])).toBe(true);
    database.sqlite.exec(
      "CREATE TRIGGER fail_recovery_insert BEFORE INSERT ON recovery_edits BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
    );
    expect(() => store.flushPendingEdits()).toThrow("disk full");
    database.sqlite.exec("DROP TRIGGER fail_recovery_insert;");

    expect(store.appendRecoveryEdit(uri, 3, [{ from: 2, to: 2, insert: "c" }])).toBe(false);
    expect(store.getRecoveryBuffer(uri)).toMatchObject({ content: "a", rev: 1 });
    database.close();
  });

  it("runs the other sweeps when one fails", () => {
    const database = new StateDatabase(databasePath());
    let ran = false;
    database.registerSweep("broken", () => {
      throw new Error("broken on purpose");
    });
    database.registerSweep("working", () => {
      ran = true;
    });
    database.sweep();
    expect(ran).toBe(true);
    database.close();
  });

  it("quarantines a corrupt database with its WAL and SHM files, starts fresh, and reports the copy", async () => {
    await fs.mkdir(stateDir, { recursive: true });
    const corruptMain = Buffer.from("not a valid sqlite database at all");
    const corruptWal = Buffer.from("wal bytes to keep");
    const corruptShm = Buffer.from("shm bytes to keep");
    await fs.writeFile(databasePath(), corruptMain);
    await fs.writeFile(`${databasePath()}-wal`, corruptWal);
    await fs.writeFile(`${databasePath()}-shm`, corruptShm);

    const filePath = path.join(root, "fresh.txt");
    await fs.writeFile(filePath, "hello\n", "utf8");

    let keptCopyPath: string | undefined;
    await withAuthority(async (authority) => {
      const recovery = authority.getEditorState().recovery;
      expect(recovery).toMatchObject({ isProtected: true, wasDamaged: true });
      keptCopyPath = recovery?.damagedCopyPath;
      expect(keptCopyPath).toBeDefined();
      expect(path.dirname(keptCopyPath!)).toBe(stateDir);
      expect(await fs.readFile(keptCopyPath!)).toEqual(corruptMain);
      expect(await fs.readFile(`${keptCopyPath!}-wal`)).toEqual(corruptWal);
      expect(await fs.stat(`${keptCopyPath!}-shm`)).toBeDefined();

      const opened = await authority.openFile(filePath);
      const edit = authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 0, to: 0, insert: "saved-" }],
      });
      expect(edit.applied).toBe(true);
    });

    await withAuthority(async (reopened) => {
      expect(reopened.getEditorState().recovery).toEqual({
        isProtected: true,
        wasDamaged: false,
      });
      const opened = await reopened.openFile(filePath);
      expect(opened.recoveredFromStore).toBe(true);
      expect(reopened.getBufferSnapshot(opened.uri)?.content).toBe("saved-hello\n");
    });
  });

  it("detects B-tree corruption behind a valid header and keeps the damaged file", async () => {
    await leaveUnsavedWork(path.join(root, "notes.txt"));
    const bytes = await fs.readFile(databasePath());
    const corrupted = Buffer.from(bytes);
    corrupted.fill(0xff, 4096);
    await fs.writeFile(databasePath(), corrupted);

    await withAuthority(async (authority) => {
      const recovery = authority.getEditorState().recovery;
      expect(recovery?.isProtected).toBe(true);
      expect(recovery?.wasDamaged).toBe(true);
      expect(recovery?.damagedCopyPath).toBeDefined();
      expect(await fs.readFile(recovery!.damagedCopyPath!)).toEqual(corrupted);
    });
  });

  it("detects missing tables when user_version is already current and keeps the file", async () => {
    await fs.mkdir(stateDir, { recursive: true });
    const raw = new DatabaseSync(databasePath());
    raw.exec("PRAGMA user_version = 3");
    raw.close();

    await withAuthority(async (authority) => {
      const recovery = authority.getEditorState().recovery;
      expect(recovery?.isProtected).toBe(true);
      expect(recovery?.wasDamaged).toBe(true);
      expect(recovery?.damagedCopyPath).toBeDefined();
      expect(await fs.stat(recovery!.damagedCopyPath!)).toBeDefined();
    });
  });

  it("never overwrites earlier damaged backups across repeated corrupt startups", async () => {
    await fs.mkdir(stateDir, { recursive: true });
    await fs.writeFile(databasePath(), "first corrupt db", "utf8");
    let firstCopy: string | undefined;
    await withAuthority(async (authority) => {
      firstCopy = authority.getEditorState().recovery?.damagedCopyPath;
    });

    await fs.writeFile(databasePath(), "second corrupt db", "utf8");
    let secondCopy: string | undefined;
    await withAuthority(async (authority) => {
      secondCopy = authority.getEditorState().recovery?.damagedCopyPath;
    });

    expect(firstCopy).toBeDefined();
    expect(secondCopy).toBeDefined();
    expect(secondCopy).not.toBe(firstCopy);
    expect(await fs.readFile(firstCopy!, "utf8")).toBe("first corrupt db");
    expect(await fs.readFile(secondCopy!, "utf8")).toBe("second corrupt db");
  });

  it("does not quarantine a healthy database on transient SQLITE_BUSY during startup checks", async () => {
    await leaveUnsavedWork(path.join(root, "notes.txt"));
    const originalPrepare = Object.getOwnPropertyDescriptor(DatabaseSync.prototype, "prepare")!
      .value as (this: DatabaseSync, sql: string) => ReturnType<DatabaseSync["prepare"]>;
    const busy = Object.assign(new Error("database is locked"), {
      code: "ERR_SQLITE_ERROR",
      errcode: 5,
      errstr: "database is locked",
    });
    const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (sql.includes("FROM folders LIMIT 0")) {
        throw busy;
      }
      return originalPrepare.call(this, sql);
    });
    try {
      const database = new StateDatabase(databasePath());
      expect(database.isEphemeral).toBe(true);
      expect(database.status).toMatchObject({
        isProtected: false,
        wasDamaged: false,
      });
      database.close();
    } finally {
      spy.mockRestore();
    }

    const entries = await fs.readdir(stateDir);
    expect(entries.filter((name) => name.includes(".damaged-"))).toEqual([]);
    await withAuthority(async (authority) => {
      expect(authority.getEditorState().recovery).toEqual({
        isProtected: true,
        wasDamaged: false,
      });
      expect(authority.listUnsavedWork().length).toBe(1);
    });
  });

  it("falls straight back to memory without reopening or deleting a pre-copied WAL when quarantine fails", async () => {
    await fs.mkdir(stateDir, { recursive: true });
    const corruptMain = Buffer.from("corrupt database bytes");
    const corruptWal = Buffer.from("important wal bytes");
    await fs.writeFile(databasePath(), corruptMain);
    await fs.writeFile(`${databasePath()}-wal`, corruptWal);

    const renameSpy = vi.spyOn(fsSync, "renameSync").mockImplementation(() => {
      throw new Error("EBUSY: file locked");
    });
    try {
      const database = new StateDatabase(databasePath());
      expect(database.isEphemeral).toBe(true);
      expect(database.status).toMatchObject({
        isProtected: false,
        wasDamaged: true,
      });
      expect(database.status.damagedCopyPath).toBeUndefined();
      database.close();
    } finally {
      renameSpy.mockRestore();
    }

    expect(await fs.readFile(databasePath())).toEqual(corruptMain);
    const entries = await fs.readdir(stateDir);
    const preservedWal = entries.find((name) => name.endsWith(".sqlite-wal"));
    expect(preservedWal).toBeDefined();
    expect(await fs.readFile(path.join(stateDir, preservedWal!))).toEqual(corruptWal);
  });

  it.runIf(process.platform !== "win32")(
    "starts in memory and warns when a damaged database cannot even be moved aside",
    async () => {
      await fs.mkdir(stateDir, { recursive: true });
      await fs.writeFile(databasePath(), "corrupt bytes", "utf8");
      await fs.chmod(stateDir, 0o555);
      try {
        await withAuthority(async (authority) => {
          const recovery = authority.getEditorState().recovery;
          expect(recovery?.wasDamaged).toBe(true);
          expect(recovery?.isProtected).toBe(false);
          expect(recovery?.damagedCopyPath).toBeUndefined();
          const created = authority.createUntitled("still works\n");
          expect(authority.getBufferSnapshot(created.uri)?.content).toBe("still works\n");
        });
      } finally {
        await fs.chmod(stateDir, 0o755);
      }
      expect(await fs.readFile(databasePath(), "utf8")).toBe("corrupt bytes");
    },
  );
});

const WRITE_BLOCKING_TABLES = [
  "recovery_buffers",
  "recovery_edits",
  "window_state",
  "folders",
  "questions",
] as const;

function installDiskFullTriggers(databasePath: string): void {
  const raw = new DatabaseSync(databasePath);
  try {
    for (const table of WRITE_BLOCKING_TABLES) {
      for (const action of ["INSERT", "UPDATE", "DELETE"] as const) {
        raw.exec(
          `CREATE TRIGGER IF NOT EXISTS block_${table}_${action} BEFORE ${action} ON ${table} BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;`,
        );
      }
    }
  } finally {
    raw.close();
  }
}

function removeDiskFullTriggers(databasePath: string): void {
  const raw = new DatabaseSync(databasePath);
  try {
    for (const table of WRITE_BLOCKING_TABLES) {
      for (const action of ["INSERT", "UPDATE", "DELETE"] as const) {
        raw.exec(`DROP TRIGGER IF EXISTS block_${table}_${action};`);
      }
    }
  } finally {
    raw.close();
  }
}

describe("when the recovery database cannot be written", () => {
  const databasePath = (): string => path.join(stateDir, "authority.sqlite");

  it("keeps edits, batched flushes, saves, closes, and desk updates working truthfully and warns", async () => {
    const fileA = path.join(root, "a.txt");
    const fileB = path.join(root, "b.txt");
    const fileC = path.join(root, "c.txt");
    await fs.writeFile(fileA, "alpha\n", "utf8");
    await fs.writeFile(fileB, "beta\n", "utf8");
    await fs.writeFile(fileC, "gamma\n", "utf8");
    await leaveUnsavedWork(fileC);

    await withAuthority(async (authority) => {
      const events: AuthorityEvent[] = [];
      authority.subscribe((event) => events.push(event));

      const openedA = await authority.openFile(fileA);
      const openedB = await authority.openFile(fileB);
      const openedC = await authority.openFile(fileC);
      expect(authority.getEditorState().recovery).toEqual({
        isProtected: true,
        wasDamaged: false,
      });

      const firstEditA = authority.applyRawChanges({
        uri: openedA.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: openedA.rev,
        changes: [{ from: 0, to: 0, insert: "1" }],
      });
      expect(firstEditA.applied).toBe(true);

      installDiskFullTriggers(databasePath());

      let revA = firstEditA.rev;
      for (let index = 0; index < 70; index++) {
        const outcome = authority.applyRawChanges({
          uri: openedA.uri,
          actorId: HUMAN_ACTOR_ID,
          baseRev: revA,
          changes: [{ from: 0, to: 0, insert: "x" }],
        });
        expect(outcome.applied).toBe(true);
        revA = outcome.rev;
      }

      const editB = authority.editBuffer({
        uri: openedB.uri,
        actorId: "agent:test",
        loadId: openedB.loadId,
        baseRev: openedB.rev,
        edits: [{ kind: "match", oldText: "beta", newText: "BETA" }],
      });
      expect(editB).toMatchObject({ applied: true, dirty: true });
      expect(authority.getBufferSnapshot(openedB.uri)?.content).toBe("BETA\n");

      const saveC = await authority.saveBuffer(openedC.uri);
      expect(saveC).toMatchObject({ saved: true, conflict: false });
      expect(await fs.readFile(fileC, "utf8")).toBe("abcon disk\n");

      expect(authority.getEditorState().recovery).toMatchObject({
        isProtected: false,
        wasDamaged: false,
      });
      expect(
        events.some(
          (event) =>
            event.kind === "recovery_status_changed" && event.recovery.isProtected === false,
        ),
      ).toBe(true);
      expect(
        events.some(
          (event) => event.kind === "buffer_saved" && event.uri === openedC.uri && !event.dirty,
        ),
      ).toBe(true);

      const unsavedUris = authority.listUnsavedWork().map((work) => work.uri);
      expect(unsavedUris).toContain(openedA.uri);
      expect(unsavedUris).toContain(openedB.uri);
      expect(unsavedUris).not.toContain(openedC.uri);

      authority.closeBuffer(openedC.uri);
      const reopenedC = await authority.openFile(fileC);
      expect(reopenedC.recoveredFromStore).toBe(false);
      expect(authority.getBufferSnapshot(reopenedC.uri)?.content).toBe("abcon disk\n");

      authority.desk.saveSettings({
        textSize: 16,
        calmMotion: true,
        filesOpen: false,
        stashGesture: "swipe_top_edge",
      });
      await authority.folders.open(root);

      removeDiskFullTriggers(databasePath());

      const afterSpaceBack = authority.applyRawChanges({
        uri: openedA.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: revA,
        changes: [{ from: 0, to: 0, insert: "!" }],
      });
      expect(afterSpaceBack.applied).toBe(true);
      expect(authority.getEditorState().recovery).toEqual({
        isProtected: true,
        wasDamaged: false,
      });
      expect(
        events.some(
          (event) =>
            event.kind === "recovery_status_changed" && event.recovery.isProtected === true,
        ),
      ).toBe(true);
    });

    await withAuthority(async (reopened) => {
      const recoveredA = await reopened.openFile(fileA);
      const recoveredB = await reopened.openFile(fileB);
      const cleanC = await reopened.openFile(fileC);
      expect(recoveredA.recoveredFromStore).toBe(true);
      expect(reopened.getBufferSnapshot(recoveredA.uri)?.content).toBe(
        `!${"x".repeat(70)}1alpha\n`,
      );
      expect(recoveredB.recoveredFromStore).toBe(true);
      expect(reopened.getBufferSnapshot(recoveredB.uri)?.content).toBe("BETA\n");
      expect(cleanC.recoveredFromStore).toBe(false);
    });
  });

  it("reports warning when the timed recovery flush fails", async () => {
    const filePath = path.join(root, "timed.txt");
    await fs.writeFile(filePath, "hello\n", "utf8");

    await withAuthority(async (authority) => {
      const opened = await authority.openFile(filePath);
      const first = authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 0, to: 0, insert: "A" }],
      });
      expect(first.applied).toBe(true);

      installDiskFullTriggers(databasePath());
      const second = authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: first.rev,
        changes: [{ from: 1, to: 1, insert: "B" }],
      });
      expect(second.applied).toBe(true);

      await expect
        .poll(() => authority.getEditorState().recovery?.isProtected, { timeout: 2_000 })
        .toBe(false);
    });
  });

  it("reports true outcomes to MCP agents on buffer_edit and buffer_save when the DB is full", async () => {
    const filePath = path.join(root, "mcp-full.txt");
    await fs.writeFile(filePath, "one\ntwo\n", "utf8");
    const endpoint = resolveLocalIpcEndpoint({
      profile: `t${crypto.randomBytes(4).toString("hex")}`,
      stateDir,
    });
    const authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
    const server = await startAuthorityIpcServer(authority, endpoint);
    const mcp = await createInMemoryStdioMcpClient(endpoint);
    try {
      const init = await mcp.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test-agent", version: "1.0.0" },
      });
      expect(init.error).toBeUndefined();
      await mcp.notify("notifications/initialized");

      const opened = await authority.openFile(filePath);
      installDiskFullTriggers(databasePath());

      const editResponse = await callTool(mcp, "buffer_edit", {
        uri: opened.uri,
        loadId: opened.loadId,
        baseRev: opened.rev,
        edits: [{ kind: "match", oldText: "one", newText: "ONE" }],
      });
      expect(editResponse.result?.["isError"]).not.toBe(true);
      expect(editResponse.result?.["structuredContent"]).toMatchObject({
        applied: true,
        dirty: true,
      });

      const saveResponse = await callTool(mcp, "buffer_save", { uri: opened.uri });
      expect(saveResponse.result?.["isError"]).not.toBe(true);
      expect(saveResponse.result?.["structuredContent"]).toMatchObject({
        saved: true,
      });
      expect(await fs.readFile(filePath, "utf8")).toBe("ONE\ntwo\n");

      const stateResponse = await callTool(mcp, "editor_state");
      expect(stateResponse.result?.["structuredContent"]).toMatchObject({
        recovery: { isProtected: false, wasDamaged: false },
      });
    } finally {
      await mcp.close();
      await server.close();
      await authority.close();
    }
  });

  it("handles SQLITE_FULL from max_page_count on StateDatabase and reports unprotected status", () => {
    const database = new StateDatabase(databasePath());
    const store = new RecoveryStore(database);
    database.sqlite.exec("PRAGMA max_page_count = 4;");
    expect(() =>
      store.saveRecoveryBuffer({
        uri: "file:///workspace/huge.txt",
        content: "x".repeat(64_000),
        knownFileText: "",
        lineEnding: "lf",
        hasBom: false,
        dirty: true,
        rev: 1,
        updatedAtMs: 1,
      }),
    ).toThrow(/full/i);
    expect(database.status).toMatchObject({ isProtected: false, wasDamaged: false });
    database.close();
  });

  it("keeps closed unsaved work intact and recoverable when discardUnsavedWork fails", async () => {
    const filePath = path.join(root, "closed.txt");
    const otherPath = path.join(root, "other.txt");
    await leaveUnsavedWork(filePath);
    await fs.writeFile(otherPath, "other\n", "utf8");
    installDiskFullTriggers(databasePath());

    await withAuthority(async (authority) => {
      const [work] = authority.listUnsavedWork();
      expect(work).toBeDefined();
      expect(() => authority.discardUnsavedWork(work!.uri)).toThrow(/full/i);
      expect(authority.getEditorState().recovery?.isProtected).toBe(false);

      expect(authority.listUnsavedWork()).toMatchObject([{ uri: work!.uri, isOpen: false }]);

      removeDiskFullTriggers(databasePath());
      const openedOther = await authority.openFile(otherPath);
      authority.applyRawChanges({
        uri: openedOther.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: openedOther.rev,
        changes: [{ from: 0, to: 0, insert: "x" }],
      });
      expect(authority.getEditorState().recovery?.isProtected).toBe(true);
      expect(authority.listUnsavedWork().map((entry) => entry.uri)).toContain(work!.uri);

      const recovered = await authority.openFile(filePath);
      expect(recovered.recoveredFromStore).toBe(true);
      expect(authority.getBufferSnapshot(recovered.uri)?.content).toBe("abcon disk\n");
    });
  });

  it("does not falsely clear isProtected on 0-row writes, empty moves, pending edits, or failing sweeps", async () => {
    const cleanFile = path.join(root, "clean.txt");
    await fs.writeFile(cleanFile, "clean\n", "utf8");
    const database = new StateDatabase(databasePath());
    const recoveryStore = new RecoveryStore(database);
    const deskStore = new DeskStore(database);
    const folderStore = new FolderStore(database);

    installDiskFullTriggers(databasePath());
    database.recordWriteFailure(new Error("database or disk is full"));
    expect(database.status.isProtected).toBe(false);

    expect(deskStore.deleteQuestion("missing-question")).toBe(true);
    expect(folderStore.saveExpandedPaths("missing-folder", ["a"])).toBe(true);
    expect(
      folderStore.moveFolder({
        folderId: "missing-folder",
        rootUri: filePathToDocumentUri(root),
        rootPath: root,
        openedAtMs: 1,
      }),
    ).toBe(true);
    recoveryStore.moveRecoveryBuffers({
      from: filePathToDocumentUri(cleanFile),
      to: filePathToDocumentUri(path.join(root, "clean2.txt")),
    });
    database.tryRecoverWrites();
    expect(database.status.isProtected).toBe(false);

    removeDiskFullTriggers(databasePath());
    database.tryRecoverWrites();
    expect(database.status.isProtected).toBe(true);
    database.close();
  });

  it("keeps isProtected false until buffered pending edits actually flush", async () => {
    const filePath = path.join(root, "buffered.txt");
    await fs.writeFile(filePath, "hello\n", "utf8");

    await withAuthority(async (authority) => {
      const opened = await authority.openFile(filePath);
      const first = authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 0, to: 0, insert: "1" }],
      });
      expect(first.applied).toBe(true);

      const raw = new DatabaseSync(databasePath());
      raw.exec(
        "CREATE TRIGGER block_edit_ins BEFORE INSERT ON recovery_edits BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;",
      );
      raw.exec(
        "CREATE TRIGGER block_state_ins BEFORE INSERT ON window_state BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;",
      );
      raw.exec(
        "CREATE TRIGGER block_state_upd BEFORE UPDATE ON window_state BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;",
      );
      raw.close();

      authority.desk.saveSettings({
        textSize: 15,
        calmMotion: false,
        filesOpen: true,
        stashGesture: "swipe_top_edge",
      });
      expect(authority.getEditorState().recovery?.isProtected).toBe(false);

      authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: first.rev,
        changes: [{ from: 1, to: 1, insert: "2" }],
      });

      const raw2 = new DatabaseSync(databasePath());
      raw2.exec("DROP TRIGGER block_state_ins; DROP TRIGGER block_state_upd;");
      raw2.close();

      authority.desk.saveSettings({
        textSize: 16,
        calmMotion: false,
        filesOpen: true,
        stashGesture: "swipe_top_edge",
      });
      expect(authority.getEditorState().recovery?.isProtected).toBe(false);

      const raw3 = new DatabaseSync(databasePath());
      raw3.exec("DROP TRIGGER block_edit_ins;");
      raw3.close();

      authority.desk.saveSettings({
        textSize: 17,
        calmMotion: false,
        filesOpen: true,
        stashGesture: "swipe_top_edge",
      });
      expect(authority.getEditorState().recovery?.isProtected).toBe(true);
    });

    await withAuthority(async (reopened) => {
      const opened = await reopened.openFile(filePath);
      expect(opened.recoveredFromStore).toBe(true);
      expect(reopened.getBufferSnapshot(opened.uri)?.content).toBe("12hello\n");
    });
  });

  it("handles open dirty rename, saveUntitledAs, and closed dirty rename without duplicates or orphans when DB writes fail", async () => {
    const openPath = path.join(root, "open-old.txt");
    const closedPath = path.join(root, "closed-old.txt");
    const namedUntitledPath = path.join(root, "named-untitled.txt");
    await leaveUnsavedWork(openPath);
    await leaveUnsavedWork(closedPath);

    await withAuthority(async (authority) => {
      const opened = await authority.openFile(openPath);
      const untitled = authority.createUntitled("brand new\n");

      installDiskFullTriggers(databasePath());

      const renamedOpen = await authority.renameEntry(openPath, "open-new.txt");
      const renamedClosed = await authority.renameEntry(closedPath, "closed-new.txt");
      const savedUntitled = await authority.saveUntitledAs(untitled.uri, namedUntitledPath);
      expect(savedUntitled.dirty).toBe(false);
      expect(await fs.readFile(namedUntitledPath, "utf8")).toBe("brand new\n");

      const unsavedWhileFull = authority.listUnsavedWork().map((entry) => entry.uri);
      expect(unsavedWhileFull).toEqual(
        expect.arrayContaining([renamedOpen.uri, renamedClosed.uri]),
      );
      expect(unsavedWhileFull).toHaveLength(2);
      expect(unsavedWhileFull).not.toContain(opened.uri);
      expect(unsavedWhileFull).not.toContain(untitled.uri);
      expect(unsavedWhileFull).not.toContain(filePathToDocumentUri(closedPath));

      removeDiskFullTriggers(databasePath());
      const triggerSync = authority.applyRawChanges({
        uri: renamedOpen.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 0, to: 0, insert: "!" }],
      });
      expect(triggerSync.applied).toBe(true);
      expect(authority.getEditorState().recovery?.isProtected).toBe(true);
    });

    await withAuthority(async (reopened) => {
      const openNewPath = path.join(root, "open-new.txt");
      const closedNewPath = path.join(root, "closed-new.txt");
      const unsavedAfterRestart = reopened.listUnsavedWork().map((entry) => entry.uri);
      expect(unsavedAfterRestart).toEqual(
        expect.arrayContaining([
          filePathToDocumentUri(openNewPath),
          filePathToDocumentUri(closedNewPath),
        ]),
      );
      expect(unsavedAfterRestart).toHaveLength(2);

      const recoveredOpen = await reopened.openFile(openNewPath);
      const recoveredClosed = await reopened.openFile(closedNewPath);
      expect(recoveredOpen.recoveredFromStore).toBe(true);
      expect(reopened.getBufferSnapshot(recoveredOpen.uri)?.content).toBe("!abcon disk\n");
      expect(recoveredClosed.recoveredFromStore).toBe(true);
      expect(reopened.getBufferSnapshot(recoveredClosed.uri)?.content).toBe("abcon disk\n");
    });
  });

  it("keeps moved arrangements and updated questions in memory and persists them when DB writes recover", async () => {
    const filePath = path.join(root, "doc.txt");
    await fs.writeFile(filePath, "line 1\n", "utf8");
    const oldUri = filePathToDocumentUri(filePath);
    const newPath = path.join(root, "doc-renamed.txt");
    const newUri = filePathToDocumentUri(newPath);

    await withAuthority(async (authority) => {
      authority.desk.saveArrangement({
        folderId: null,
        sheets: [{ uri: oldUri, view: "text", stashed: false }],
        shown: [oldUri],
        share: 0.5,
        activeUri: oldUri,
        drafts: [],
      });

      const raw = new DatabaseSync(databasePath());
      raw
        .prepare("INSERT INTO questions (question_id, asked_at_ms, body) VALUES (:id, :at, :body)")
        .run({
          id: "q-1",
          at: 100,
          body: JSON.stringify({
            questionId: "q-1",
            folderId: null,
            message: "check this",
            marks: [
              {
                markId: "m-1",
                number: 1,
                uri: oldUri,
                space: "text",
                kind: "box",
                points: [{ x: 0, y: 0 }],
                words: "note",
                anchor: { from: 0, to: 4 },
                quote: "line",
              },
            ],
            picturePaths: [],
            agentId: "agent:1",
            askedAtMs: 100,
            status: "waiting",
            answers: [],
          }),
        });
      raw.close();
    });

    await withAuthority(async (authority) => {
      authority.desk.load();
      installDiskFullTriggers(databasePath());

      await authority.renameEntry(filePath, "doc-renamed.txt");
      expect(authority.desk.currentArrangement?.shown).toEqual([newUri]);
      expect(authority.desk.load().questions[0]?.marks[0]?.uri).toBe(newUri);

      removeDiskFullTriggers(databasePath());
      authority.desk.saveSettings({
        textSize: 15,
        calmMotion: false,
        filesOpen: true,
        stashGesture: "swipe_top_edge",
      });
      expect(authority.getEditorState().recovery?.isProtected).toBe(true);
    });

    await withAuthority(async (reopened) => {
      const deskState = reopened.desk.load();
      expect(deskState.arrangement?.shown).toEqual([newUri]);
      expect(deskState.questions[0]?.marks[0]?.uri).toBe(newUri);
    });
  });

  it("defers recovery sync during followMove so renaming right as writes recover never writes back under the old URI", async () => {
    const oldPath = path.join(root, "reenter-a.txt");
    const newPath = path.join(root, "reenter-b.txt");
    await leaveUnsavedWork(oldPath);

    await withAuthority(async (authority) => {
      const opened = await authority.openFile(oldPath);
      installDiskFullTriggers(databasePath());
      const edited = authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 0, to: 0, insert: "!" }],
      });
      expect(edited.applied).toBe(true);
      await expect
        .poll(() => authority.getEditorState().recovery?.isProtected, { timeout: 2_000 })
        .toBe(false);

      removeDiskFullTriggers(databasePath());
      const moved = await authority.renameEntry(oldPath, "reenter-b.txt");
      expect(moved.uri).toBe(filePathToDocumentUri(newPath));
      expect(authority.getEditorState().recovery?.isProtected).toBe(true);
    });

    await withAuthority(async (reopened) => {
      expect(reopened.listUnsavedWork().map((work) => work.uri)).toEqual([
        filePathToDocumentUri(newPath),
      ]);
      const opened = await reopened.openFile(newPath);
      expect(opened.recoveredFromStore).toBe(true);
      expect(reopened.getBufferSnapshot(opened.uri)?.content).toBe("!abcon disk\n");
    });
  });

  it("keeps renamed closed unsaved work separate when the old path is reused while DB writes fail", async () => {
    const oldPath = path.join(root, "reused-a.txt");
    const newPath = path.join(root, "reused-b.txt");
    await leaveUnsavedWork(oldPath);

    await withAuthority(async (authority) => {
      installDiskFullTriggers(databasePath());

      await authority.renameEntry(oldPath, "reused-b.txt");

      await fs.writeFile(oldPath, "brand new a\n", "utf8");
      const openedNewA = await authority.openFile(oldPath);
      expect(openedNewA.recoveredFromStore).toBe(false);
      expect(authority.getBufferSnapshot(openedNewA.uri)?.content).toBe("brand new a\n");

      const editedA = authority.applyRawChanges({
        uri: openedNewA.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: openedNewA.rev,
        changes: [{ from: 0, to: 0, insert: "FRESH " }],
      });
      expect(editedA.applied).toBe(true);
      expect(await authority.saveBuffer(openedNewA.uri)).toMatchObject({ saved: true });
      authority.closeBuffer(openedNewA.uri);

      expect(authority.listUnsavedWork().map((work) => work.uri)).toEqual([
        filePathToDocumentUri(newPath),
      ]);

      removeDiskFullTriggers(databasePath());
      authority.desk.saveSettings({
        textSize: 15,
        calmMotion: false,
        filesOpen: true,
        stashGesture: "swipe_top_edge",
      });
      expect(authority.getEditorState().recovery?.isProtected).toBe(true);
    });

    await withAuthority(async (reopened) => {
      expect(reopened.listUnsavedWork().map((work) => work.uri)).toEqual([
        filePathToDocumentUri(newPath),
      ]);
      const openedA = await reopened.openFile(oldPath);
      expect(openedA.recoveredFromStore).toBe(false);
      expect(reopened.getBufferSnapshot(openedA.uri)?.content).toBe("FRESH brand new a\n");

      const openedB = await reopened.openFile(newPath);
      expect(openedB.recoveredFromStore).toBe(true);
      expect(reopened.getBufferSnapshot(openedB.uri)?.content).toBe("abcon disk\n");
    });
  });

  it("does not overwrite a newer arrangement with a stale pending arrangement on synchronous recovery", async () => {
    const uriOld = filePathToDocumentUri(path.join(root, "old-sheet.txt"));
    const uriNew = filePathToDocumentUri(path.join(root, "new-sheet.txt"));

    await withAuthority(async (authority) => {
      installDiskFullTriggers(databasePath());
      authority.desk.saveArrangement({
        folderId: null,
        sheets: [{ uri: uriOld, view: "text", stashed: false }],
        shown: [uriOld],
        share: 0.5,
        activeUri: uriOld,
        drafts: [],
      });
      expect(authority.getEditorState().recovery?.isProtected).toBe(false);

      removeDiskFullTriggers(databasePath());
      authority.desk.saveArrangement({
        folderId: null,
        sheets: [{ uri: uriNew, view: "text", stashed: false }],
        shown: [uriNew],
        share: 0.5,
        activeUri: uriNew,
        drafts: [],
      });
      expect(authority.getEditorState().recovery?.isProtected).toBe(true);
    });

    await withAuthority(async (reopened) => {
      expect(reopened.desk.load().arrangement?.shown).toEqual([uriNew]);
    });
  });
});
