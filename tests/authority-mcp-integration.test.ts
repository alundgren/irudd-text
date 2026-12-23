import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { HUMAN_ACTOR_ID, createSelection } from "../packages/core/src/index.ts";
import {
  AuthorityIpcClient,
  AuthorityService,
  IPC_PROTOCOL_VERSION,
  resolveLocalIpcEndpoint,
  startAuthorityIpcServer,
  type LocalIpcEndpoint,
} from "../packages/authority/src/index.ts";
import {
  callTool,
  createInMemoryStdioMcpClient,
  firstTextBlock,
  type JsonRpcMessage,
} from "../simulation/fakes/in-memory-mcp-client.ts";

const tempRoots: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function makeTestEndpoint(stateDir: string): LocalIpcEndpoint {
  const token = crypto.randomBytes(6).toString("hex");
  return resolveLocalIpcEndpoint({
    profile: `t${token}`,
    stateDir,
  });
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("Timed out waiting for condition.");
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("authority persistence, disk sync, and folder discovery", () => {
  it("preserves UTF-8 BOM + CRLF on save and recovers dirty buffers via SQLite WAL", async () => {
    const root = await makeTempDir("irudd-persist-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "sample.txt");
    await fs.writeFile(filePath, "\uFEFFalpha\r\nbeta\r\n", "utf8");

    const firstAuthority = new AuthorityService({ stateDir, enableDiskWatcher: false });
    const opened = await firstAuthority.openFile(filePath);
    const edited = firstAuthority.editBuffer({
      uri: opened.uri,
      actorId: HUMAN_ACTOR_ID,
      loadId: opened.loadId,
      baseRev: opened.rev,
      edits: [{ kind: "match", oldText: "beta", newText: "BETA_UNSAVED" }],
    });
    expect(edited.applied).toBe(true);
    expect(edited.saved).toBe(false);
    await firstAuthority.close();

    const recoveredAuthority = new AuthorityService({ stateDir, enableDiskWatcher: false });
    try {
      const reopened = await recoveredAuthority.openFile(filePath);
      expect(reopened.recoveredFromStore).toBe(true);
      expect(reopened.dirty).toBe(true);

      const content = recoveredAuthority.readBuffer({ uri: reopened.uri });
      expect(content.lines.map((line) => line.text)).toEqual(["alpha", "BETA_UNSAVED", ""]);

      await recoveredAuthority.saveBuffer(reopened.uri);
      const savedBytes = await fs.readFile(filePath, "utf8");
      expect(savedBytes).toBe("\uFEFFalpha\r\nBETA_UNSAVED\r\n");
    } finally {
      await recoveredAuthority.close();
    }
  });

  it("syncs clean external disk writes while preserving cursor/undo and flags conflicts when dirty", async () => {
    const root = await makeTempDir("irudd-watch-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "watched.txt");
    await fs.writeFile(filePath, "one\ntwo\nthree\n", "utf8");

    const authority = new AuthorityService({
      stateDir,
      enableDiskWatcher: true,
      watcherDebounceMs: 30,
    });
    try {
      const opened = await authority.openFile(filePath);
      authority.updateSelection(opened.uri, HUMAN_ACTOR_ID, createSelection(8, 8));
      const humanEdit = authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 8, to: 8, insert: "!" }],
        selectionAfter: createSelection(9, 9),
      });
      expect(humanEdit.applied).toBe(true);
      await authority.saveBuffer(opened.uri);

      await fs.writeFile(filePath, "ONE\ntwo\n!three\n", "utf8");
      await waitForCondition(() => {
        const snap = authority.getBufferSnapshot(opened.uri);
        return snap?.content === "ONE\ntwo\n!three\n";
      });

      const afterExternal = authority.getBufferSnapshot(opened.uri)!;
      expect(afterExternal.summary.dirty).toBe(false);
      expect(afterExternal.selection).toEqual({ anchor: 9, head: 9 });

      const undone = authority.undo(opened.uri, HUMAN_ACTOR_ID);
      expect(undone.applied).toBe(true);
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("ONE\ntwo\nthree\n");

      await fs.writeFile(filePath, "CONFLICTING_DISK\n", "utf8");
      await waitForCondition(
        () => authority.getBufferSnapshot(opened.uri)?.summary.hasDiskConflict === true,
      );
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("ONE\ntwo\nthree\n");

      const reloaded = await authority.resolveDiskConflict(opened.uri, "reload_disk");
      expect(reloaded.hasDiskConflict).toBe(false);
      expect(reloaded.dirty).toBe(false);
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("CONFLICTING_DISK\n");
    } finally {
      await authority.close();
    }
  });

  it("discovers files in plain folders and persists stable folder identities", async () => {
    const root = await makeTempDir("irudd-folder-");
    const workspaceDir = path.join(root, "plain-folder");
    const stateDir = path.join(root, "state");
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.writeFile(path.join(workspaceDir, "a.txt"), "a", "utf8");
    await fs.writeFile(path.join(workspaceDir, "b.md"), "b", "utf8");

    const authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
    try {
      const firstOpen = await authority.openFolder(workspaceDir);
      const secondOpen = await authority.openFolder(workspaceDir);
      expect(firstOpen.folderId).toBe(secondOpen.folderId);

      const listing = await authority.readDirectory(workspaceDir);
      expect(listing.entries.map((entry) => entry.name)).toEqual(["a.txt", "b.md"]);
    } finally {
      await authority.close();
    }
  });
});

describe("errors across local IPC", () => {
  it("tells callers what kind of failure it was", async () => {
    const root = await makeTempDir("irudd-ipc-errors-");
    const endpoint = makeTestEndpoint(path.join(root, "state"));
    const authority = new AuthorityService({
      stateDir: endpoint.stateDir,
      enableDiskWatcher: false,
    });
    const server = await startAuthorityIpcServer(authority, endpoint);
    const client = new AuthorityIpcClient({ endpoint, clientName: "test", role: "agent" });
    try {
      await expect(client.call("undo", { uri: "untitled:missing" })).rejects.toMatchObject({
        code: "buffer_not_open",
      });
      await expect(
        client.call("openFile", { path: path.join(root, "missing.txt") }),
      ).rejects.toMatchObject({ code: "file_not_found" });
      await expect(client.call("openFile", { path: "relative.txt" })).rejects.toMatchObject({
        code: "invalid_target",
      });
    } finally {
      client.close();
      await server.close();
      await authority.close();
    }
  });
});

describe("local IPC security", () => {
  it("rejects IPC connections with an invalid handshake secret", async () => {
    const root = await makeTempDir("irudd-ipc-auth-");
    const endpoint = makeTestEndpoint(path.join(root, "state"));
    const authority = new AuthorityService({
      stateDir: endpoint.stateDir,
      enableDiskWatcher: false,
    });
    const server = await startAuthorityIpcServer(authority, endpoint);
    try {
      const responseLine = await new Promise<string>((resolve, reject) => {
        const socket = net.createConnection(endpoint.socketPath);
        let received = "";
        socket.setEncoding("utf8");
        socket.once("connect", () => {
          socket.write(
            `${JSON.stringify({
              kind: "hello",
              protocolVersion: IPC_PROTOCOL_VERSION,
              secret: "wrong-secret",
              clientName: "intruder",
              role: "agent",
            })}\n`,
          );
        });
        socket.on("data", (chunk: string) => {
          received += chunk;
        });
        socket.once("close", () => resolve(received));
        socket.once("error", reject);
      });
      const parsed = JSON.parse(responseLine.trim()) as { readonly code?: string };
      expect(parsed.code).toBe("unauthorized");
    } finally {
      await server.close();
      await authority.close();
    }
  });
});

async function expectDirectoryReadInPages(
  mcp: Awaited<ReturnType<typeof createInMemoryStdioMcpClient>>,
  workspaceDir: string,
): Promise<void> {
  await fs.writeFile(path.join(workspaceDir, "second.md"), "", "utf8");
  const firstPage = (await callTool(mcp, "directory_read", { path: workspaceDir, limit: 1 }))
    .result?.["structuredContent"] as {
    readonly entries: readonly { readonly name: string }[];
    readonly totalEntries: number;
    readonly nextCursor: string;
  };
  expect(firstPage).toMatchObject({ entries: [{ name: "notes.md" }], totalEntries: 2 });
  const lastPage = await callTool(mcp, "directory_read", {
    path: workspaceDir,
    cursor: firstPage.nextCursor,
  });
  expect(lastPage.result?.["structuredContent"]).toMatchObject({
    entries: [{ name: "second.md" }],
    truncated: false,
  });
  expect(lastPage.result?.["structuredContent"]).not.toHaveProperty("nextCursor");
}

describe("MCP stdio bridge lifecycle", () => {
  it("stays alive before authority starts, handles buffer-only MCP edits/conflicts, and reconnects after restart", async () => {
    const root = await makeTempDir("irudd-mcp-e2e-");
    const workspaceDir = path.join(root, "workspace");
    const stateDir = path.join(root, "state");
    await fs.mkdir(workspaceDir, { recursive: true });
    const filePath = path.join(workspaceDir, "notes.md");
    await fs.writeFile(filePath, "line1\nline2\nline3\nline4\n", "utf8");

    const endpoint = makeTestEndpoint(stateDir);
    const mcp = await createInMemoryStdioMcpClient(endpoint);
    try {
      const init = await mcp.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test-agent", version: "1.0.0" },
      });
      expect(init.error).toBeUndefined();
      await mcp.notify("notifications/initialized");

      const listed = await mcp.request("tools/list");
      const tools = (listed.result?.["tools"] as { readonly name: string }[]) ?? [];
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        "buffer_edit",
        "buffer_history",
        "buffer_new",
        "buffer_read",
        "buffer_resolve_conflict",
        "buffer_save",
        "buffer_save_as",
        "directory_read",
        "editor_open",
        "editor_state",
        "entry_delete",
        "entry_rename",
        "file_create",
        "file_list_show",
        "folder_create",
        "folder_files",
        "folder_search",
        "marks_answer",
        "marks_wait",
        "marks_wipe",
        "strip_show",
        "unsaved_discard",
        "unsaved_list",
        "window_act",
        "window_look",
      ]);

      const offlineState = await callTool(mcp, "editor_state");
      expect(offlineState.result?.["isError"]).toBe(true);
      expect(firstTextBlock(offlineState)).toContain("not running");

      let authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
      let server = await startAuthorityIpcServer(authority, endpoint);
      const rendererClient = new AuthorityIpcClient({
        endpoint,
        clientName: "desktop-renderer",
        role: "renderer",
        subscribeEvents: true,
      });

      try {
        const opened = await callTool(mcp, "editor_open", {
          folderPath: workspaceDir,
          filePath,
          line: 2,
          column: 1,
        });
        expect(opened.result?.["isError"]).not.toBe(true);
        const openResult = opened.result?.["structuredContent"] as {
          readonly file: { readonly uri: string; readonly loadId: string; readonly rev: number };
        };
        const { uri, loadId, rev: baseRev } = openResult.file;

        const readResult = (await callTool(mcp, "buffer_read", { uri, startLine: 1, endLine: 4 }))
          .result?.["structuredContent"] as {
          readonly loadId: string;
          readonly truncated: boolean;
          readonly lines: readonly { readonly number: number; readonly text: string }[];
        };
        expect(readResult.loadId).toBe(loadId);
        expect(readResult.truncated).toBe(false);
        expect(readResult.lines[1]?.text).toBe("line2");

        await rendererClient.call("applyRawChanges", {
          uri: uri as `file:${string}`,
          baseRev,
          changes: [{ from: 0, to: 5, insert: "LINE_ONE" }],
        });

        const found = await callTool(mcp, "folder_search", {
          folderPath: workspaceDir,
          query: "line_one",
        });
        expect(found.result?.["structuredContent"]).toEqual({
          matches: [{ uri, line: 1, column: 1, text: "LINE_ONE" }],
          truncated: false,
        });

        await expectDirectoryReadInPages(mcp, workspaceDir);

        const disjointEdit = (
          await callTool(mcp, "buffer_edit", {
            uri,
            loadId,
            baseRev,
            edits: [{ kind: "match", oldText: "line4", newText: "LINE_FOUR" }],
          })
        ).result?.["structuredContent"] as {
          readonly applied: boolean;
          readonly saved: boolean;
          readonly rebased: boolean;
          readonly dirty: boolean;
        };
        expect(disjointEdit).toMatchObject({
          applied: true,
          saved: false,
          rebased: true,
          dirty: true,
        });
        expect(await fs.readFile(filePath, "utf8")).toBe("line1\nline2\nline3\nline4\n");

        const conflictResponse = await callTool(mcp, "buffer_edit", {
          uri,
          loadId,
          baseRev,
          edits: [{ kind: "match", oldText: "line1", newText: "STALE" }],
        });
        expect(conflictResponse.result?.["isError"]).toBe(true);
        expect(firstTextBlock(conflictResponse)).toContain("edit_conflict");
        expect(firstTextBlock(conflictResponse)).toContain("LINE_ONE");

        const staleLoadResponse = await callTool(mcp, "buffer_edit", {
          uri,
          loadId: "stale-load-id",
          baseRev,
          edits: [{ kind: "match", oldText: "line2", newText: "STALE" }],
        });
        expect(staleLoadResponse.result?.["isError"]).toBe(true);
        expect(firstTextBlock(staleLoadResponse)).toContain("buffer_reloaded");

        const saved = (await callTool(mcp, "buffer_save", { uri })).result?.[
          "structuredContent"
        ] as { readonly saved: boolean };
        expect(saved.saved).toBe(true);
        expect(await fs.readFile(filePath, "utf8")).toBe("LINE_ONE\nline2\nline3\nLINE_FOUR\n");
      } finally {
        rendererClient.close();
        await server.close();
        await authority.close();
      }

      authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
      server = await startAuthorityIpcServer(authority, endpoint);
      try {
        const afterRestartResponse = await callTool(mcp, "editor_state");
        expect(afterRestartResponse.result?.["isError"]).not.toBe(true);
        const afterRestart = afterRestartResponse.result?.["structuredContent"] as {
          readonly folders: readonly unknown[];
        };
        expect(afterRestart.folders.length).toBe(1);
      } finally {
        await server.close();
        await authority.close();
      }
    } finally {
      await mcp.close();
    }
  });
});

describe("Node subprocess binaries", () => {
  it("runs authority-daemon.ts and mcp-shim.ts as real Node subprocesses with clean stdio framing", async () => {
    const root = await makeTempDir("irudd-spawn-e2e-");
    const stateDir = path.join(root, "state");
    const endpoint = makeTestEndpoint(stateDir);
    const repoRoot = path.resolve(import.meta.dirname, "..");
    const daemonScript = path.join(repoRoot, "packages/authority/src/bin/authority-daemon.ts");
    const shimScript = path.join(repoRoot, "packages/mcp-bridge/src/bin/mcp-shim.ts");
    const env = {
      ...process.env,
      IRUDD_PROFILE: endpoint.profile,
      IRUDD_STATE_DIR: endpoint.stateDir,
      IRUDD_SOCKET_PATH: endpoint.socketPath,
      IRUDD_SECRET_PATH: endpoint.secretPath,
    };

    const daemon = spawn(process.execPath, [daemonScript], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const shim = spawn(process.execPath, [shimScript], { env, stdio: ["pipe", "pipe", "pipe"] });

    try {
      let daemonReady = false;
      daemon.stderr.setEncoding("utf8");
      daemon.stderr.on("data", (chunk: string) => {
        if (chunk.includes("listening on")) {
          daemonReady = true;
        }
      });
      await waitForCondition(() => daemonReady, 5_000);

      let stdoutBuffer = "";
      const received: JsonRpcMessage[] = [];
      shim.stdout.setEncoding("utf8");
      shim.stdout.on("data", (chunk: string) => {
        stdoutBuffer += chunk;
        let newlineIndex = stdoutBuffer.indexOf("\n");
        while (newlineIndex >= 0) {
          const line = stdoutBuffer.slice(0, newlineIndex).trim();
          stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
          if (line.length > 0) {
            received.push(JSON.parse(line) as JsonRpcMessage);
          }
          newlineIndex = stdoutBuffer.indexOf("\n");
        }
      });

      shim.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "spawn-test", version: "1.0.0" },
          },
        })}\n`,
      );
      await waitForCondition(() => received.some((msg) => msg.id === 1), 5_000);
      shim.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );
      shim.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "editor_state", arguments: {} },
        })}\n`,
      );
      await waitForCondition(() => received.some((msg) => msg.id === 2), 5_000);

      const stateResponse = received.find((msg) => msg.id === 2);
      expect(stateResponse?.result?.["isError"]).not.toBe(true);
      const structured = stateResponse?.result?.["structuredContent"] as {
        readonly windowAttached?: boolean;
      };
      expect(structured?.windowAttached).toBe(false);
    } finally {
      shim.stdin.end();
      const waitExit = (child: ReturnType<typeof spawn>): Promise<void> =>
        new Promise((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
          }
          child.once("exit", () => resolve());
          child.kill();
        });
      await Promise.all([waitExit(shim), waitExit(daemon)]);
    }
  });
});
