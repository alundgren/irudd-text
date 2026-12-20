import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { AuthorityService, filePathToDocumentUri } from "../packages/authority/src/index.ts";
import { HUMAN_ACTOR_ID, type DocumentUri } from "../packages/core/src/index.ts";
import { DeliveryScheduler } from "./support/delivery-scheduler.ts";
import { ScheduledDisk } from "./support/scheduled-disk.ts";

const FILE_NAME = "notes.txt";
const WATCHER_NOTICE = `watcher notices ${FILE_NAME}`;

interface AuthorityWithTimedDisk {
  readonly authority: AuthorityService;
  readonly disk: ScheduledDisk;
  readonly filePath: string;
  readonly uri: DocumentUri;
  readonly deliver: (...labels: readonly string[]) => Promise<void>;
  readonly deliverEverything: () => Promise<void>;
  readonly bufferText: () => string | undefined;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

function waitForPendingWork(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function openFileWithTimedDisk(initialFileText: string): Promise<AuthorityWithTimedDisk> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-close-reopen-")));
  const scheduler = new DeliveryScheduler();
  const disk = new ScheduledDisk(scheduler);
  const filePath = path.join(root, FILE_NAME);
  const authority = new AuthorityService({
    stateDir: path.join(root, "state"),
    diskFiles: disk.diskFiles,
    watchFile: (watchedPath, onChange) => disk.watchFile(watchedPath, onChange),
  });
  cleanups.push(async () => {
    authority.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const uri = filePathToDocumentUri(filePath);

  const deliverEverything = async (): Promise<void> => {
    for (;;) {
      await waitForPendingWork();
      if (scheduler.deliverOldestReady() === undefined) {
        return;
      }
    }
  };
  const deliver = async (...labels: readonly string[]): Promise<void> => {
    for (const label of labels) {
      await waitForPendingWork();
      if (scheduler.deliverOldestReadyLabelled(label) === undefined) {
        throw new Error(
          `"${label}" is not waiting. Waiting now: ${scheduler.readyLabels().join(", ")}`,
        );
      }
    }
    await waitForPendingWork();
  };

  disk.writeNow(filePath, initialFileText);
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
