import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { HUMAN_ACTOR_ID } from "../packages/core/src/index.ts";
import { AuthorityService, type AuthorityEvent } from "../packages/authority/src/index.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function openFileHolding(fileText: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-save-"));
  const filePath = path.join(root, "notes.txt");
  await fs.writeFile(filePath, fileText, "utf8");
  const authority = new AuthorityService({
    stateDir: path.join(root, "state"),
    enableDiskWatcher: false,
  });
  cleanups.push(async () => {
    authority.close();
    await fs.rm(root, { recursive: true, force: true });
  });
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
    anotherProgramWrites: (text: string) => fs.writeFile(filePath, text, "utf8"),
    fileText: () => fs.readFile(filePath, "utf8"),
    buffer: () => authority.getBufferSnapshot(uri)!,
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
});
