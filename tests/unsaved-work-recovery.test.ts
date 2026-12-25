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
  nodeDiskFiles,
} from "@irudd-text/authority";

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

      await fs.writeFile(filePath, "changed outside\n", "utf8");
      await expect.poll(() => authority.getBufferSnapshot(uri)?.content).toBe("changed outside\n");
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

      await fs.writeFile(filePath, "changed outside\n", "utf8");
      await expect.poll(() => authority.getBufferSnapshot(uri)?.content).toBe("changed outside\n");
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

  it("refuses a database from a newer version without changing it", async () => {
    await leaveUnsavedWork(path.join(root, "notes.txt"));
    const raw = new DatabaseSync(databasePath());
    raw.exec("PRAGMA user_version = 9999");
    raw.close();

    expect(() => new AuthorityService({ stateDir })).toThrow("newer version");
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
});
