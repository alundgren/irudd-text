import crypto from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { HUMAN_ACTOR_ID } from "../packages/core/src/index.ts";
import {
  AuthorityIpcClient,
  AuthorityService,
  IPC_PROTOCOL_VERSION,
  readDiskFile,
  resolveLocalIpcEndpoint,
  startAuthorityIpcServer,
  writeEndpointCredentialsAtomic,
  type LocalIpcEndpoint,
} from "../packages/authority/src/index.ts";

const tempRoots: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function startFakeAuthority(
  endpoint: LocalIpcEndpoint,
  onRequest: (
    socket: net.Socket,
    request: { readonly id: string; readonly method: string },
  ) => void,
): Promise<net.Server> {
  const server = net.createServer((socket) => {
    let received = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      received += chunk;
      let newlineIndex = received.indexOf("\n");
      while (newlineIndex >= 0) {
        const message = JSON.parse(received.slice(0, newlineIndex)) as {
          readonly kind: string;
          readonly id: string;
          readonly method: string;
        };
        received = received.slice(newlineIndex + 1);
        if (message.kind === "hello") {
          socket.write(
            `${JSON.stringify({ kind: "welcome", protocolVersion: IPC_PROTOCOL_VERSION, actorId: "a1" })}\n`,
          );
        } else {
          onRequest(socket, message);
        }
        newlineIndex = received.indexOf("\n");
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint.socketPath, () => resolve());
  });
  writeEndpointCredentialsAtomic(endpoint);
  return server;
}

describe("authority save races, conflicts, encoding, and canonical paths", () => {
  it("preserves edits made during an in-flight save and never moves rev backwards", async () => {
    const root = await makeTempDir("irudd-save-race-");
    const filePath = path.join(root, "race.txt");
    await fs.writeFile(filePath, "one\n", "utf8");

    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      const opened = await authority.openFile(filePath);
      authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 0, to: 0, insert: "A" }],
      });

      const savePromise = authority.saveBuffer(opened.uri);
      authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: 1,
        changes: [{ from: 0, to: 0, insert: "B" }],
      });
      const saveResult = await savePromise;

      const snapshot = authority.getBufferSnapshot(opened.uri)!;
      expect(saveResult.saved).toBe(true);
      expect(snapshot.content).toBe("BAone\n");
      expect(snapshot.summary.rev).toBe(2);
      expect(snapshot.summary.dirty).toBe(true);
    } finally {
      await authority.close();
    }
  });

  it("refuses to overwrite external disk changes on save unless force is set", async () => {
    const root = await makeTempDir("irudd-save-conflict-");
    const filePath = path.join(root, "conflict.txt");
    await fs.writeFile(filePath, "base\n", "utf8");

    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      const opened = await authority.openFile(filePath);
      authority.editBuffer({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        loadId: opened.loadId,
        baseRev: opened.rev,
        edits: [{ kind: "match", oldText: "base", newText: "local" }],
      });

      await fs.writeFile(filePath, "pulled-from-git\n", "utf8");
      const refused = await authority.saveBuffer(opened.uri);
      expect(refused.saved).toBe(false);
      expect(refused.conflict).toBe(true);
      expect(await fs.readFile(filePath, "utf8")).toBe("pulled-from-git\n");

      const forced = await authority.saveBuffer(opened.uri, { force: true });
      expect(forced.saved).toBe(true);
      expect(await fs.readFile(filePath, "utf8")).toBe("local\n");
    } finally {
      await authority.close();
    }
  });

  it("opens non-UTF-8 files read-only, deduplicates case-variant paths, and rejects relative paths", async () => {
    const root = await makeTempDir("irudd-paths-");
    const textPath = path.join(root, "CaseFile.txt");
    const binaryPath = path.join(root, "latin1.bin");
    await fs.writeFile(textPath, "hello\n", "utf8");
    await fs.writeFile(binaryPath, Buffer.from([0x61, 0xff, 0x00, 0x62]));

    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      await expect(authority.openFile("relative/file.txt")).rejects.toThrow("must be absolute");

      const openedBin = await authority.openFile(binaryPath);
      expect(openedBin.readOnly).toBe(true);
      const editBin = authority.editBuffer({
        uri: openedBin.uri,
        actorId: HUMAN_ACTOR_ID,
        loadId: openedBin.loadId,
        baseRev: openedBin.rev,
        edits: [{ kind: "replace", text: "corrupt" }],
      });
      expect(editBin.applied).toBe(false);

      const first = await authority.openFile(textPath);
      if (process.platform === "win32" || process.platform === "darwin") {
        const variant = path.join(root, "casefile.txt");
        const second = await authority.openFile(variant);
        expect(second.uri).toBe(first.uri);
        expect(authority.getEditorState().buffers.length).toBe(2);
      }
    } finally {
      await authority.close();
    }
  });

  it("restores dirty untitled buffers across restarts and reads empty folders directly", async () => {
    const root = await makeTempDir("irudd-untitled-");
    const stateDir = path.join(root, "state");
    const emptyFolder = path.join(root, "empty");
    await fs.mkdir(emptyFolder, { recursive: true });

    const first = new AuthorityService({ stateDir, enableDiskWatcher: false });
    const listing = await first.folders.readDirectory(emptyFolder);
    expect(listing.entries).toEqual([]);
    expect(listing.truncated).toBe(false);
    const note = first.createUntitled("precious unsaved notes");
    await first.close();

    const second = new AuthorityService({ stateDir, enableDiskWatcher: false });
    try {
      const fresh = second.createUntitled("");
      expect(fresh.uri).not.toBe(note.uri);
      expect(second.getBufferSnapshot(note.uri)?.content).toBe("precious unsaved notes");
    } finally {
      await second.close();
    }
  });
});

describe("loadId reload detection, keep_buffer resolution, and close recovery cleanup", () => {
  it("rejects stale loadId after close+reopen or authority restart even when rev is 0", async () => {
    const root = await makeTempDir("irudd-load-id-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "reloaded.txt");
    await fs.writeFile(filePath, "alpha\nbeta\n", "utf8");

    const first = new AuthorityService({ stateDir, enableDiskWatcher: false });
    let firstLoadId = "";
    let uri: `file:${string}`;
    try {
      const opened = await first.openFile(filePath);
      firstLoadId = opened.loadId;
      uri = opened.uri as `file:${string}`;
      first.closeBuffer(uri);

      await fs.writeFile(filePath, "REPLACED\nbeta\n", "utf8");
      const reopened = await first.openFile(filePath);
      expect(reopened.rev).toBe(0);
      expect(reopened.loadId).not.toBe(firstLoadId);

      const staleReopenEdit = first.editBuffer({
        uri,
        actorId: "agent-1",
        loadId: firstLoadId,
        baseRev: 0,
        edits: [{ kind: "match", oldText: "alpha", newText: "STALE" }],
      });
      expect(staleReopenEdit.applied).toBe(false);
      expect(staleReopenEdit.reloaded).toBe(true);
      expect(staleReopenEdit.loadId).toBe(reopened.loadId);
      expect(first.getBufferSnapshot(uri)?.content).toBe("REPLACED\nbeta\n");
    } finally {
      await first.close();
    }

    const second = new AuthorityService({ stateDir, enableDiskWatcher: false });
    try {
      const afterRestart = await second.openFile(filePath);
      expect(afterRestart.loadId).not.toBe(firstLoadId);
      const staleRestartEdit = second.editBuffer({
        uri,
        actorId: "agent-1",
        loadId: firstLoadId,
        baseRev: 0,
        edits: [{ kind: "match", oldText: "alpha", newText: "STALE" }],
      });
      expect(staleRestartEdit.applied).toBe(false);
      expect(staleRestartEdit.reloaded).toBe(true);
    } finally {
      await second.close();
    }
  });

  it("allows saving without force after keep_buffer while still catching newer disk edits", async () => {
    const root = await makeTempDir("irudd-keep-buffer-");
    const filePath = path.join(root, "keep.txt");
    await fs.writeFile(filePath, "base\n", "utf8");

    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      const opened = await authority.openFile(filePath);
      authority.editBuffer({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        loadId: opened.loadId,
        baseRev: opened.rev,
        edits: [{ kind: "match", oldText: "base", newText: "local" }],
      });

      await fs.writeFile(filePath, "external-v1\n", "utf8");
      const firstSave = await authority.saveBuffer(opened.uri);
      expect(firstSave.saved).toBe(false);
      expect(firstSave.conflict).toBe(true);

      const kept = await authority.resolveDiskConflict(opened.uri, "keep_buffer");
      expect(kept.hasDiskConflict).toBe(false);
      expect(kept.dirty).toBe(true);

      const savedAfterKeep = await authority.saveBuffer(opened.uri);
      expect(savedAfterKeep.saved).toBe(true);
      expect(await fs.readFile(filePath, "utf8")).toBe("local\n");

      authority.editBuffer({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        loadId: opened.loadId,
        baseRev: savedAfterKeep.rev,
        edits: [{ kind: "match", oldText: "local", newText: "local-v2" }],
      });
      await fs.writeFile(filePath, "external-v2\n", "utf8");
      const laterConflict = await authority.saveBuffer(opened.uri);
      expect(laterConflict.saved).toBe(false);
      expect(laterConflict.conflict).toBe(true);
    } finally {
      await authority.close();
    }
  });

  it("deletes recovery state when a dirty buffer is explicitly closed", async () => {
    const root = await makeTempDir("irudd-close-recovery-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "discarded.txt");
    await fs.writeFile(filePath, "disk-original\n", "utf8");

    const first = new AuthorityService({ stateDir, enableDiskWatcher: false });
    const opened = await first.openFile(filePath);
    first.editBuffer({
      uri: opened.uri,
      actorId: HUMAN_ACTOR_ID,
      loadId: opened.loadId,
      baseRev: opened.rev,
      edits: [{ kind: "match", oldText: "disk-original", newText: "discard-me" }],
    });
    const untitled = first.createUntitled("discard-untitled");
    first.closeBuffer(opened.uri);
    first.closeBuffer(untitled.uri);
    await first.close();

    const second = new AuthorityService({ stateDir, enableDiskWatcher: false });
    try {
      expect(second.getBufferSnapshot(untitled.uri)).toBeUndefined();
      const reopened = await second.openFile(filePath);
      expect(reopened.recoveredFromStore).toBe(false);
      expect(reopened.dirty).toBe(false);
      expect(second.getBufferSnapshot(reopened.uri)?.content).toBe("disk-original\n");
    } finally {
      await second.close();
    }
  });
});

describe("Line ending detection and normalization on disk", () => {
  it("detects lone-CR and mixed CRLF+CR files and normalizes lone CR on save", async () => {
    const root = await makeTempDir("irudd-cr-eol-");
    const crFile = path.join(root, "classic-mac.txt");
    const mixedFile = path.join(root, "mixed-crlf-cr.txt");
    await fs.writeFile(crFile, "one\rtwo\rthree\r", "utf8");
    await fs.writeFile(mixedFile, "a\r\nprogress 10%\rprogress 20%\r\nb\r\n", "utf8");

    const crDisk = await Effect.runPromise(readDiskFile(crFile));
    expect(crDisk.lineEnding).toBe("cr");
    expect(crDisk.preferredSaveLineEnding).toBe("lf");

    const mixedDisk = await Effect.runPromise(readDiskFile(mixedFile));
    expect(mixedDisk.lineEnding).toBe("mixed");
    expect(mixedDisk.preferredSaveLineEnding).toBe("crlf");

    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      const openedCr = await authority.openFile(crFile);
      await authority.saveBuffer(openedCr.uri);
      expect(await fs.readFile(crFile, "utf8")).toBe("one\ntwo\nthree\n");

      const openedMixed = await authority.openFile(mixedFile);
      await authority.saveBuffer(openedMixed.uri);
      expect(await fs.readFile(mixedFile, "utf8")).toBe(
        "a\r\nprogress 10%\r\nprogress 20%\r\nb\r\n",
      );
    } finally {
      await authority.close();
    }
  });
});

describe("IPC single-instance safety and non-retry of mutations", () => {
  it("prevents a second daemon on the same endpoint from overwriting the first daemon's secret", async () => {
    const root = await makeTempDir("irudd-dup-daemon-");
    const endpoint = resolveLocalIpcEndpoint({
      profile: `dup${crypto.randomBytes(4).toString("hex")}`,
      stateDir: path.join(root, "state"),
    });
    const firstAuthority = new AuthorityService({
      stateDir: endpoint.stateDir,
      enableDiskWatcher: false,
    });
    const secondAuthority = new AuthorityService({
      stateDir: endpoint.stateDir,
      enableDiskWatcher: false,
    });
    const firstServer = await startAuthorityIpcServer(firstAuthority, endpoint);
    const client = new AuthorityIpcClient({
      endpoint,
      clientName: "verify-client",
      role: "agent",
    });

    try {
      await expect(startAuthorityIpcServer(secondAuthority, endpoint)).rejects.toThrow();
      const state = await client.call("getEditorState", {});
      expect(state.windowAttached).toBe(false);
    } finally {
      client.close();
      await firstServer.close();
      await firstAuthority.close();
      await secondAuthority.close();
    }
  });

  it("does not retry mutating RPC calls when the server drops the connection mid-request", async () => {
    const root = await makeTempDir("irudd-no-retry-");
    const endpoint = resolveLocalIpcEndpoint({
      profile: `nr${crypto.randomBytes(4).toString("hex")}`,
      stateDir: path.join(root, "state"),
    });
    const receivedMethods: string[] = [];
    const fakeServer = await startFakeAuthority(endpoint, (socket, request) => {
      receivedMethods.push(request.method);
      socket.destroy();
    });

    const client = new AuthorityIpcClient({
      endpoint,
      clientName: "no-retry",
      role: "agent",
    });

    try {
      await expect(client.call("undo", { uri: "untitled:missing" })).rejects.toThrow();
      expect(receivedMethods).toEqual(["undo"]);
    } finally {
      client.close();
      await new Promise<void>((resolve) => fakeServer.close(() => resolve()));
    }
  });

  it("refuses a reply that does not have the shape the call promises", async () => {
    const root = await makeTempDir("irudd-bad-reply-");
    const endpoint = resolveLocalIpcEndpoint({
      profile: `br${crypto.randomBytes(4).toString("hex")}`,
      stateDir: path.join(root, "state"),
    });
    const fakeServer = await startFakeAuthority(endpoint, (socket, request) => {
      const result = {
        uri: "untitled:1",
        loadId: "load-1",
        rev: "3",
        saved: true,
        conflict: false,
      };
      socket.write(`${JSON.stringify({ kind: "response", id: request.id, ok: true, result })}\n`);
    });
    const client = new AuthorityIpcClient({ endpoint, clientName: "bad-reply", role: "agent" });
    try {
      await expect(client.call("saveBuffer", { uri: "untitled:1" })).rejects.toThrow("rev");
    } finally {
      client.close();
      await new Promise<void>((resolve) => fakeServer.close(() => resolve()));
    }
  });
});

describe("reload from disk", () => {
  it("replaces unsaved text with the file, even when the file still matches the last save", async () => {
    const root = await makeTempDir("irudd-reload-");
    const filePath = path.join(root, "reload.txt");
    await fs.writeFile(filePath, "on disk\n", "utf8");

    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      const opened = await authority.openFile(filePath);
      authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 0, to: 0, insert: "typed " }],
      });

      const reloaded = await authority.resolveDiskConflict(opened.uri, "reload_disk");

      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("on disk\n");
      expect(reloaded.dirty).toBe(false);
      expect(reloaded.hasDiskConflict).toBe(false);
    } finally {
      await authority.close();
    }
  });
});

describe("line endings changed by another program", () => {
  it("keeps the file's new line endings on the next save, with or without unsaved text", async () => {
    const root = await makeTempDir("irudd-line-endings-");
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      for (const typeBeforeTheFileChanges of [false, true]) {
        const filePath = path.join(root, `endings-${typeBeforeTheFileChanges}.txt`);
        await fs.writeFile(filePath, "a\nb\n", "utf8");
        const opened = await authority.openFile(filePath);
        const typeAtStart = (): void => {
          authority.applyRawChanges({
            uri: opened.uri,
            actorId: HUMAN_ACTOR_ID,
            baseRev: opened.rev,
            changes: [{ from: 0, to: 0, insert: "x" }],
          });
        };
        if (typeBeforeTheFileChanges) {
          typeAtStart();
        }
        await fs.writeFile(filePath, "a\r\nb\r\n", "utf8");
        await authority.syncFileFromDisk(opened.uri);
        if (!typeBeforeTheFileChanges) {
          typeAtStart();
        }

        const saved = await authority.saveBuffer(opened.uri);

        expect(saved.saved).toBe(true);
        expect(await fs.readFile(filePath, "utf8")).toBe("xa\r\nb\r\n");
      }
    } finally {
      await authority.close();
    }
  });

  it("keeps CRLF after the file was saved with a single line and no line break", async () => {
    const root = await makeTempDir("irudd-one-line-");
    const filePath = path.join(root, "one-line.txt");
    await fs.writeFile(filePath, "a\r\nb\r\n", "utf8");
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      const opened = await authority.openFile(filePath);
      authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: 0,
        changes: [{ from: 1, to: 4, insert: "" }],
      });
      await authority.saveBuffer(opened.uri);
      expect(await fs.readFile(filePath, "utf8")).toBe("a");
      await authority.syncFileFromDisk(opened.uri);

      authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: 1,
        changes: [{ from: 1, to: 1, insert: "\nb" }],
      });
      await authority.saveBuffer(opened.uri);

      expect(await fs.readFile(filePath, "utf8")).toBe("a\r\nb");
    } finally {
      await authority.close();
    }
  });

  it("keeps a conversion made while the editor was closed with unsaved text", async () => {
    const root = await makeTempDir("irudd-recovered-endings-");
    const filePath = path.join(root, "recovered.txt");
    const stateDir = path.join(root, "state");
    await fs.writeFile(filePath, "a\nb\n", "utf8");
    const beforeRestart = new AuthorityService({ stateDir, enableDiskWatcher: false });
    const opened = await beforeRestart.openFile(filePath);
    beforeRestart.applyRawChanges({
      uri: opened.uri,
      actorId: HUMAN_ACTOR_ID,
      baseRev: 0,
      changes: [{ from: 0, to: 0, insert: "x" }],
    });
    await beforeRestart.close();
    await fs.writeFile(filePath, "a\r\nb\r\n", "utf8");

    const afterRestart = new AuthorityService({ stateDir, enableDiskWatcher: false });
    try {
      const reopened = await afterRestart.openFile(filePath);
      expect(reopened.recoveredFromStore).toBe(true);
      const saved = await afterRestart.saveBuffer(reopened.uri);

      expect(saved.saved).toBe(true);
      expect(await fs.readFile(filePath, "utf8")).toBe("xa\r\nb\r\n");
    } finally {
      await afterRestart.close();
    }
  });
});

describe("read-only binary files and disk sync", () => {
  const prepend = (
    authority: AuthorityService,
    uri: Parameters<AuthorityService["applyRawChanges"]>[0]["uri"],
    baseRev: number,
    insert: string,
  ) =>
    authority.applyRawChanges({
      uri,
      actorId: HUMAN_ACTOR_ID,
      baseRev,
      changes: [{ from: 0, to: 0, insert }],
    });

  it("syncs content and readOnly both ways between binary and plain text via sync or reload", async () => {
    const root = await makeTempDir("irudd-ro-sync-");
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      for (const action of ["sync", "reload"] as const) {
        const filePath = path.join(root, `sample-${action}.bin`);
        await fs.writeFile(filePath, Buffer.from([0x62, 0x61, 0x64, 0x00]));
        const opened = await authority.openFile(filePath);
        expect(opened.readOnly).toBe(true);
        await fs.writeFile(filePath, "good\n", "utf8");
        if (action === "sync") await authority.syncFileFromDisk(opened.uri);
        else await authority.resolveDiskConflict(opened.uri, "reload_disk");

        const snapshot = authority.getBufferSnapshot(opened.uri)!;
        expect(snapshot.content).toBe("good\n");
        expect(snapshot.summary.readOnly).toBe(false);
        expect(prepend(authority, opened.uri, snapshot.summary.rev, "ok-").applied).toBe(true);
        expect((await authority.saveBuffer(opened.uri)).saved).toBe(true);
        expect(await fs.readFile(filePath, "utf8")).toBe("ok-good\n");
      }

      const textPath = path.join(root, "turns-binary.txt");
      await fs.writeFile(textPath, "a\nb\n", "utf8");
      const openedText = await authority.openFile(textPath);
      await fs.writeFile(textPath, Buffer.from([0x61, 0x00, 0x62]));
      await authority.syncFileFromDisk(openedText.uri);

      const binSnapshot = authority.getBufferSnapshot(openedText.uri)!;
      expect(binSnapshot.content).toBe("a\0b");
      expect(binSnapshot.summary.readOnly).toBe(true);
      expect(prepend(authority, openedText.uri, binSnapshot.summary.rev, "x").applied).toBe(false);
      expect((await authority.saveBuffer(openedText.uri, { force: true })).saved).toBe(false);
    } finally {
      await authority.close();
    }
  });

  it("keeps dirty text editable on binary conflict, supports reload/keep, and recovers across restart", async () => {
    const root = await makeTempDir("irudd-dirty-to-bin-");
    const stateDir = path.join(root, "state");
    const authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
    const restartPath = path.join(root, "restart.txt");
    try {
      for (const resolution of ["reload_disk", "keep_buffer"] as const) {
        const filePath = path.join(root, `${resolution}.txt`);
        await fs.writeFile(filePath, "a\nb\n", "utf8");
        const opened = await authority.openFile(filePath);
        prepend(authority, opened.uri, opened.rev, "draft-");
        await fs.writeFile(filePath, Buffer.from([0x61, 0x00, 0x62]));
        await authority.syncFileFromDisk(opened.uri);

        const conflicted = authority.getBufferSnapshot(opened.uri)!;
        expect(conflicted.content).toBe("draft-a\nb\n");
        expect(conflicted.summary.readOnly).toBe(false);
        expect(conflicted.summary.hasDiskConflict).toBe(true);

        const resolved = await authority.resolveDiskConflict(opened.uri, resolution);
        expect(resolved.hasDiskConflict).toBe(false);
        if (resolution === "reload_disk") {
          expect(resolved.readOnly).toBe(true);
          expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("a\0b");
        } else {
          expect(resolved.readOnly).toBe(false);
          await authority.syncFileFromDisk(opened.uri);
          expect(authority.getBufferSnapshot(opened.uri)?.summary.readOnly).toBe(false);
          expect((await authority.saveBuffer(opened.uri)).saved).toBe(true);
          expect(await fs.readFile(filePath, "utf8")).toBe("draft-a\nb\n");
        }
      }
      await fs.writeFile(restartPath, "a\nb\n", "utf8");
      const openedRestart = await authority.openFile(restartPath);
      prepend(authority, openedRestart.uri, openedRestart.rev, "draft-");
    } finally {
      await authority.close();
    }

    await fs.writeFile(restartPath, Buffer.from([0x61, 0x00, 0x62]));
    const after = new AuthorityService({ stateDir, enableDiskWatcher: false });
    try {
      const reopened = await after.openFile(restartPath);
      expect(reopened.recoveredFromStore).toBe(true);
      expect(reopened.readOnly).toBe(false);
      expect(after.getBufferSnapshot(reopened.uri)?.content).toBe("draft-a\nb\n");
      expect(after.getBufferSnapshot(reopened.uri)?.summary.hasDiskConflict).toBe(true);
    } finally {
      await after.close();
    }
  });
});
