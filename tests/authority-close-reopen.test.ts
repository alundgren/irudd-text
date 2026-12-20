import { afterEach, describe, expect, it } from "vite-plus/test";
import { filePathToDocumentUri } from "../packages/authority/src/index.ts";
import { HUMAN_ACTOR_ID } from "../packages/core/src/index.ts";
import {
  startAuthorityOnScheduledDisk,
  type AuthorityOnScheduledDisk,
} from "../simulation/authority/authority-on-scheduled-disk.ts";

const FILE_NAME = "notes.txt";
const WATCHER_NOTICE = `watcher notices ${FILE_NAME}`;

let host: AuthorityOnScheduledDisk | undefined;

afterEach(async () => {
  await host?.dispose();
  host = undefined;
});

async function openFileWithTimedDisk(initialFileText: string) {
  const started = await startAuthorityOnScheduledDisk({ [FILE_NAME]: initialFileText });
  host = started;
  const { authority, disk, deliver, deliverEverything } = started;
  const filePath = started.pathOf(FILE_NAME);
  const uri = filePathToDocumentUri(filePath);

  await deliverEverything();
  const opening = authority.openFile(filePath);
  await deliverEverything();
  await opening;

  return {
    authority,
    disk,
    filePath,
    uri,
    deliver,
    deliverEverything,
    bufferText: () => authority.getBufferSnapshot(uri)?.content,
  };
}

function read(operationNumber: number, step: "takes its copy" | "returns"): string {
  return `disk read ${operationNumber} of ${FILE_NAME} ${step}`;
}

function write(operationNumber: number, step: "replaces the file" | "returns"): string {
  return `disk write ${operationNumber} of ${FILE_NAME} ${step}`;
}

describe("a buffer closed and opened again while a file operation is running", () => {
  it("does not let the old save mark the new buffer and write old text over the file", async () => {
    const { authority, disk, filePath, uri, deliver, deliverEverything, bufferText } =
      await openFileWithTimedDisk("old\n");
    authority.applyRawChanges({
      uri,
      actorId: HUMAN_ACTOR_ID,
      baseRev: 0,
      changes: [{ from: 0, to: 3, insert: "new" }],
    });

    const saving = authority.saveBuffer(uri);
    await deliver(read(2, "takes its copy"), read(2, "returns"));
    authority.closeBuffer(uri);
    const reopening = authority.openFile(filePath);
    await deliver(read(4, "takes its copy"), read(4, "returns"));
    await reopening;
    expect(bufferText()).toBe("old\n");

    await deliver(write(3, "replaces the file"), write(3, "returns"));
    expect((await saving).saved).toBe(true);
    await deliverEverything();
    expect(disk.contentOf(filePath)).toBe("new\n");
    expect(bufferText()).toBe("new\n");
    expect(authority.getBufferSnapshot(uri)?.summary.dirty).toBe(false);

    const savingAgain = authority.saveBuffer(uri);
    await deliverEverything();
    await savingAgain;
    expect(disk.contentOf(filePath)).toBe("new\n");
  });

  it("does not raise a conflict on the new buffer when the old save finds a changed file", async () => {
    const { authority, disk, filePath, uri, deliver, deliverEverything, bufferText } =
      await openFileWithTimedDisk("one\n");
    authority.applyRawChanges({
      uri,
      actorId: HUMAN_ACTOR_ID,
      baseRev: 0,
      changes: [{ from: 0, to: 0, insert: "typed " }],
    });

    disk.writeNow(filePath, "two\n");
    const saving = authority.saveBuffer(uri);
    await deliver(read(2, "takes its copy"));
    authority.closeBuffer(uri);
    await deliver(WATCHER_NOTICE);
    const reopening = authority.openFile(filePath);
    await deliver(read(3, "takes its copy"), read(3, "returns"));
    await reopening;

    await deliver(read(2, "returns"));
    expect((await saving).saved).toBe(false);
    await deliverEverything();
    expect(disk.contentOf(filePath)).toBe("two\n");
    expect(bufferText()).toBe("two\n");
    expect(authority.getBufferSnapshot(uri)?.summary.hasDiskConflict).toBe(false);
  });

  it("keeps line endings another program converted when the old save writes", async () => {
    const { authority, disk, filePath, uri, deliver, deliverEverything } =
      await openFileWithTimedDisk("one\ntwo\n");
    authority.applyRawChanges({
      uri,
      actorId: HUMAN_ACTOR_ID,
      baseRev: 0,
      changes: [{ from: 0, to: 0, insert: "typed " }],
    });

    disk.writeNow(filePath, "one\r\ntwo\r\n");
    const saving = authority.saveBuffer(uri);
    await deliver(read(2, "takes its copy"));
    authority.closeBuffer(uri);
    await deliver(WATCHER_NOTICE);
    const reopening = authority.openFile(filePath);
    await deliver(read(3, "takes its copy"), read(3, "returns"));
    await reopening;

    await deliver(read(2, "returns"));
    await deliverEverything();
    expect((await saving).saved).toBe(true);
    expect(disk.contentOf(filePath)).toBe("typed one\r\ntwo\r\n");
  });

  it("does not show an older copy of the file that a disk sync read before the close", async () => {
    const { authority, disk, filePath, uri, deliver, deliverEverything, bufferText } =
      await openFileWithTimedDisk("one\n");

    disk.writeNow(filePath, "two\n");
    await deliver(WATCHER_NOTICE, read(2, "takes its copy"));
    disk.writeNow(filePath, "three\n");
    authority.closeBuffer(uri);
    await deliver(WATCHER_NOTICE);
    const reopening = authority.openFile(filePath);
    await deliver(read(3, "takes its copy"), read(3, "returns"));
    await reopening;
    expect(bufferText()).toBe("three\n");

    await deliver(read(2, "returns"));
    await deliverEverything();
    expect(bufferText()).toBe("three\n");
    expect(authority.getBufferSnapshot(uri)?.summary.dirty).toBe(false);
  });

  it("does not show an older copy of the file that a reload read before the close", async () => {
    const { authority, disk, filePath, uri, deliver, deliverEverything, bufferText } =
      await openFileWithTimedDisk("one\n");

    const reloading = authority.resolveDiskConflict(uri, "reload_disk");
    await deliver(read(2, "takes its copy"));
    authority.closeBuffer(uri);
    disk.writeNow(filePath, "two\n");
    await deliver(WATCHER_NOTICE);
    const reopening = authority.openFile(filePath);
    await deliver(read(3, "takes its copy"), read(3, "returns"));
    const reopened = await reopening;
    expect(bufferText()).toBe("two\n");

    await deliver(read(2, "returns"));
    expect((await reloading).loadId).toBe(reopened.loadId);
    await deliverEverything();
    expect(bufferText()).toBe("two\n");
    expect(authority.getBufferSnapshot(uri)?.summary.dirty).toBe(false);
  });
});

describe("a save that finds a newer file than the editor knew", () => {
  it("does not write the copy it read over what another program wrote since", async () => {
    const { authority, disk, filePath, uri, deliver, deliverEverything, bufferText } =
      await openFileWithTimedDisk("one\n");

    disk.writeNow(filePath, "two\n");
    const saving = authority.saveBuffer(uri);
    await deliver(read(2, "takes its copy"));
    disk.writeNow(filePath, "three\n");
    await deliver(read(2, "returns"));
    expect(bufferText()).toBe("two\n");

    await deliverEverything();
    expect((await saving).saved).toBe(true);
    expect(disk.contentOf(filePath)).toBe("three\n");
    expect(bufferText()).toBe("three\n");
    expect(authority.getBufferSnapshot(uri)?.summary.dirty).toBe(false);
  });
});
