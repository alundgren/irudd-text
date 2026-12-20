import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { HUMAN_ACTOR_ID } from "../packages/core/src/index.ts";
import { AuthorityService, type AuthorityEvent } from "../packages/authority/src/index.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

const BYTES_THAT_ARE_NOT_TEXT = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0xc3, 0x28]);

async function openFileHolding(fileText: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-save-"));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, "notes.txt");
  await fs.writeFile(filePath, fileText, "utf8");
  return openWithAuthority(root, filePath);
}

async function openWithAuthority(root: string, filePath: string) {
  const stateDir = path.join(root, "state");
  const authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
  let authorityIsRunning = true;
  const stopAuthority = (): void => {
    if (authorityIsRunning) {
      authorityIsRunning = false;
      authority.close();
    }
  };
  cleanups.push(async () => stopAuthority());
  const events: AuthorityEvent[] = [];
  authority.subscribe((event) => events.push(event));
  const { uri } = await authority.openFile(filePath);
  return {
    authority,
    uri,
    events,
    typeAtStart: (text: string) =>
      authority.applyRawChanges({
        uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: authority.getBufferSnapshot(uri)!.summary.rev,
        changes: [{ from: 0, to: 0, insert: text }],
      }),
    anotherProgramWrites: (content: string | Buffer) => fs.writeFile(filePath, content),
    fileText: () => fs.readFile(filePath, "utf8"),
    fileBytes: () => fs.readFile(filePath),
    buffer: () => authority.getBufferSnapshot(uri)!,
    restart: () => {
      stopAuthority();
      return openWithAuthority(root, filePath);
    },
    restartWithRecoveryWrittenByAnOlderVersion: (storedLineEnding: string) => {
      stopAuthority();
      const database = new DatabaseSync(path.join(stateDir, "authority.sqlite"));
      database.prepare("UPDATE recovery_buffers SET line_ending = ?").run(storedLineEnding);
      database.close();
      return openWithAuthority(root, filePath);
    },
  };
}

describe("save when the file changed and the editor has not noticed yet", () => {
  it("makes a buffer with no unsaved text follow the file, with no conflict", async () => {
    const file = await openFileHolding("one\n");
    await file.anotherProgramWrites("two\n");

    const result = await file.authority.saveBuffer(file.uri);

    expect(result).toMatchObject({ saved: true, conflict: false });
    expect(file.buffer().content).toBe("two\n");
    expect(file.buffer().summary).toMatchObject({ dirty: false, hasDiskConflict: false });
    expect(await file.fileText()).toBe("two\n");
    expect(file.events.map((event) => event.kind)).not.toContain("disk_conflict");
  });

  it("raises no conflict when the file already holds the unsaved text", async () => {
    const file = await openFileHolding("one\n");
    file.typeAtStart("typed ");
    await file.anotherProgramWrites("typed one\n");

    const result = await file.authority.saveBuffer(file.uri);

    expect(result).toMatchObject({ saved: true, conflict: false });
    expect(file.buffer().summary).toMatchObject({ dirty: false, hasDiskConflict: false });
    expect(await file.fileText()).toBe("typed one\n");
  });

  it("refuses and raises a conflict when the buffer has unsaved text", async () => {
    const file = await openFileHolding("one\n");
    file.typeAtStart("typed ");
    await file.anotherProgramWrites("two\n");

    const result = await file.authority.saveBuffer(file.uri);

    expect(result).toMatchObject({ saved: false, conflict: true });
    expect(file.buffer().content).toBe("typed one\n");
    expect(file.buffer().summary).toMatchObject({ dirty: true, hasDiskConflict: true });
    expect(await file.fileText()).toBe("two\n");
  });

  it("keeps line endings another program converted, even with unsaved text", async () => {
    const file = await openFileHolding("one\ntwo\n");
    file.typeAtStart("typed ");
    await file.anotherProgramWrites("one\r\ntwo\r\n");

    const result = await file.authority.saveBuffer(file.uri);

    expect(result).toMatchObject({ saved: true, conflict: false });
    expect(await file.fileText()).toBe("typed one\r\ntwo\r\n");
  });

  it("refuses to write over a file that is no longer text", async () => {
    const file = await openFileHolding("one\n");
    await file.anotherProgramWrites(BYTES_THAT_ARE_NOT_TEXT);

    const result = await file.authority.saveBuffer(file.uri);

    expect(result).toMatchObject({ saved: false, conflict: false });
    expect(result.error).toContain("can no longer be read as text");
    expect(await file.fileBytes()).toEqual(BYTES_THAT_ARE_NOT_TEXT);
    expect(file.buffer().content).toBe("one\n");
  });

  it("refuses to write unsaved text over a file that is no longer text", async () => {
    const file = await openFileHolding("one\n");
    file.typeAtStart("typed ");
    await file.anotherProgramWrites(BYTES_THAT_ARE_NOT_TEXT);

    const result = await file.authority.saveBuffer(file.uri);

    expect(result.saved).toBe(false);
    expect(await file.fileBytes()).toEqual(BYTES_THAT_ARE_NOT_TEXT);
    expect(file.buffer().content).toBe("typed one\n");
  });
});

describe("unsaved text recovered after a restart", () => {
  it("is saved with CRLF when the file it came from had CRLF and now has one line", async () => {
    const firstRun = await openFileHolding("one\r\ntwo\r\n");
    await firstRun.anotherProgramWrites("one");
    await firstRun.authority.saveBuffer(firstRun.uri);
    expect(firstRun.buffer().content).toBe("one");
    firstRun.typeAtStart("typed\n");

    const file = await firstRun.restart();
    expect(file.buffer().content).toBe("typed\none");
    const result = await file.authority.saveBuffer(file.uri);

    expect(result.saved).toBe(true);
    expect(await file.fileText()).toBe("typed\r\none");
  });
});

describe("a forced save of unsaved text recovered from an older version", () => {
  it.each(["mixed", "cr"])(
    "keeps the line endings of the file when the stored ending is %s",
    async (storedLineEnding) => {
      const firstRun = await openFileHolding("one\r\ntwo\r\n");
      firstRun.typeAtStart("typed ");
      await firstRun.anotherProgramWrites("other\r\ntext\r\n");

      const file = await firstRun.restartWithRecoveryWrittenByAnOlderVersion(storedLineEnding);
      expect(file.buffer().content).toBe("typed one\ntwo\n");
      expect(file.buffer().summary.hasDiskConflict).toBe(true);

      const result = await file.authority.saveBuffer(file.uri, { force: true });

      expect(result.saved).toBe(true);
      expect(await file.fileText()).toBe("typed one\r\ntwo\r\n");
    },
  );
});
