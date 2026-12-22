import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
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
  it("lists files with unsaved work until they are open again", async () => {
    const filePath = path.join(root, "notes.txt");
    await leaveUnsavedWork(filePath);

    await withAuthority(async (authority) => {
      const [work, ...others] = authority.listUnsavedWork();
      expect(others).toEqual([]);
      expect(work?.uri.endsWith("/notes.txt")).toBe(true);

      await authority.openFile(filePath);
      expect(authority.listUnsavedWork()).toEqual([]);
    });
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

describe("closing the authority", () => {
  it("finishes a save that is already writing", async () => {
    const filePath = path.join(root, "notes.txt");
    await fs.writeFile(filePath, "on disk\n", "utf8");
    let startedWriting = (): void => undefined;
    let finishWriting = (): void => undefined;
    const writing = new Promise<void>((resolve) => (startedWriting = resolve));
    const allowedToFinish = new Promise<void>((resolve) => (finishWriting = resolve));
    const authority = new AuthorityService({
      stateDir,
      enableDiskWatcher: false,
      diskFiles: {
        ...nodeDiskFiles,
        replaceContent: (target, serialized) =>
          Effect.uninterruptible(
            Effect.promise(() => {
              startedWriting();
              return allowedToFinish;
            }).pipe(Effect.andThen(nodeDiskFiles.replaceContent(target, serialized))),
          ),
      },
    });
    const { uri, rev } = await authority.openFile(filePath);
    authority.applyRawChanges({
      uri,
      actorId: HUMAN_ACTOR_ID,
      baseRev: rev,
      changes: [{ from: 0, to: 0, insert: "saved " }],
    });
    const saving = authority.saveBuffer(uri).catch(() => undefined);
    await writing;
    const closing = authority.close();
    finishWriting();
    await Promise.all([saving, closing]);

    expect(await fs.readFile(filePath, "utf8")).toBe("saved on disk\n");
    expect(await fs.readdir(root)).toEqual(["notes.txt", "state"]);
    await withAuthority(async (reopened) => {
      expect(await reopened.openFile(filePath)).toMatchObject({ dirty: false });
      expect(reopened.listUnsavedWork()).toEqual([]);
    });
  });
});

describe("discarding while the file is being opened", () => {
  it("refuses, and the unsaved text is shown", async () => {
    const filePath = path.join(root, "notes.txt");
    await leaveUnsavedWork(filePath);
    await withAuthority(async (authority) => {
      const { uri } = authority.listUnsavedWork()[0]!;
      const opening = authority.openFile(filePath);
      expect(authority.listUnsavedWork()).toEqual([]);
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
