import crypto from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MessageChannel } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AuthorityIpcClient,
  AuthorityService,
  attachRendererPortSession,
  dispatchAuthorityMethod,
  resolveLocalIpcEndpoint,
  startAuthorityIpcServer,
  type AuthorityMessagePort,
  type ReadDirectoryResult,
} from "@irudd-text/authority";
import {
  CANCELLED_IPC_RESULT_TAG,
  FORWARDED_AUTHORITY_METHODS,
} from "../apps/desktop/src/ipc.contract.ts";
import {
  AuthorityPortClient,
  type PreloadMessagePort,
} from "../apps/desktop/src/preload/authority-port-client.ts";
import { createDirectoryBridge } from "../apps/desktop/src/renderer/files/directory-bridge.ts";
import { ExpandedFolders } from "../apps/desktop/src/renderer/files/expanded-folders.ts";
import { FileTreeModel } from "../apps/desktop/src/renderer/files/file-tree-model.ts";

let root: string;
let folder: string;
let stateDir: string;
const cleanups: (() => Promise<void> | void)[] = [];

function openAuthority(): AuthorityService {
  const authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
  cleanups.push(() => authority.close());
  return authority;
}

async function connect(authority: AuthorityService): Promise<AuthorityIpcClient> {
  const endpoint = resolveLocalIpcEndpoint({
    profile: `p${crypto.randomBytes(6).toString("hex")}`,
    stateDir,
  });
  const server = await startAuthorityIpcServer(authority, endpoint);
  const client = new AuthorityIpcClient({ endpoint, clientName: "test", role: "renderer" });
  cleanups.push(async () => {
    client.close();
    await server.close();
  });
  return client;
}

async function createFiles(names: readonly string[]): Promise<void> {
  await Promise.all(names.map((name) => fs.writeFile(path.join(folder, name), "")));
}

async function readAllPages(
  authority: AuthorityService,
  limit: number,
): Promise<readonly ReadDirectoryResult[]> {
  const pages = [await authority.folders.readDirectory(folder, { limit })];
  for (let cursor = pages[0]!.nextCursor; cursor !== undefined; cursor = pages.at(-1)!.nextCursor) {
    pages.push(await authority.folders.readDirectory(folder, { limit, cursor }));
  }
  return pages;
}

const namesOf = (page: ReadDirectoryResult): readonly string[] =>
  page.entries.map((entry) => entry.name);

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-paging-")));
  folder = path.join(root, "folder");
  stateDir = path.join(root, "state");
  await fs.mkdir(folder);
});

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
  await fs.rm(root, { recursive: true, force: true });
});

describe("reading a directory page by page", () => {
  it("returns every entry once, in order, with folders first", async () => {
    await fs.mkdir(path.join(folder, "zoo"));
    await createFiles(["b10.txt", "b2.txt", "a.txt", "C.txt", "b1.txt", "d.txt"]);
    const pages = await readAllPages(openAuthority(), 3);

    expect(pages.map(namesOf)).toEqual([
      ["zoo", "a.txt", "b1.txt"],
      ["b2.txt", "b10.txt", "C.txt"],
      ["d.txt"],
    ]);
    expect(pages.map((page) => page.totalEntries)).toEqual([7, 7, 7]);
    expect(pages.map((page) => page.truncated)).toEqual([true, true, false]);
  });

  it("serves later pages from the listing the first page came from", async () => {
    await createFiles(["b.txt", "c.txt", "d.txt"]);
    const authority = openAuthority();
    const first = await authority.folders.readDirectory(folder, { limit: 2 });
    await createFiles(["e.txt"]);
    const second = await authority.folders.readDirectory(folder, { cursor: first.nextCursor });
    expect(namesOf(second)).toEqual(["d.txt"]);
  });

  it("continues after the last returned name when that listing is gone", async () => {
    await createFiles(["b.txt", "c.txt", "d.txt"]);
    const first = await openAuthority().folders.readDirectory(folder, { limit: 2 });
    await createFiles(["a.txt", "bb.txt", "e.txt"]);
    await fs.rm(path.join(folder, "c.txt"));
    const second = await openAuthority().folders.readDirectory(folder, {
      cursor: first.nextCursor,
    });
    expect(namesOf(second)).toEqual(["d.txt", "e.txt"]);
    expect(second.nextCursor).toBeUndefined();
  });

  it("rejects cursors it did not hand out", async () => {
    const authority = openAuthority();
    for (const cursor of ["", "nonsense", Buffer.from('{"name":1}').toString("base64url")]) {
      await expect(authority.folders.readDirectory(folder, { cursor })).rejects.toMatchObject({
        code: "invalid_cursor",
      });
    }
  });

  it("ends a page early when long names would make the reply too large to send", async () => {
    const names = Array.from({ length: 4_500 }, (_, index) => `${"漢".repeat(76)}${index}`);
    await createFiles(names);
    const client = await connect(openAuthority());
    const first = await client.call("readDirectory", { path: folder, limit: 50_000 });
    expect(first.entries.length).toBeLessThan(names.length);
    const rest = await client.call("readDirectory", { path: folder, cursor: first.nextCursor });
    expect(first.entries.length + rest.entries.length).toBe(names.length);
  });
});

describe("cancelling a directory read", () => {
  it("stops reading the directory and lets go of it", async () => {
    await createFiles(Array.from({ length: 1_500 }, (_, index) => `f${index}`));
    const authority = openAuthority();
    const controller = new AbortController();
    const openFolder = fs.opendir;
    let closing: { readonly mock: { readonly calls: readonly unknown[] } } | undefined;
    vi.spyOn(fs, "opendir").mockImplementation(async (...args) => {
      const opened = await openFolder(...args);
      closing = vi.spyOn(opened, "close");
      const read = opened.read.bind(opened) as () => Promise<Dirent | null>;
      vi.spyOn(opened, "read").mockImplementation((() => {
        controller.abort();
        return read();
      }) as typeof opened.read);
      return opened;
    });
    const reading = authority.folders.readDirectory(folder, {}, controller.signal);
    await expect(reading).rejects.toMatchObject({ code: "request_cancelled" });
    await vi.waitFor(() => expect(closing?.mock.calls.length).toBeGreaterThan(0));
    await expect(
      authority.folders.readDirectory(folder, {}, controller.signal),
    ).rejects.toMatchObject({
      code: "request_cancelled",
    });
    await fs.rm(folder, { recursive: true });
  });

  function holdReads(authority: AuthorityService): readonly AbortSignal[] {
    const signals: AbortSignal[] = [];
    vi.spyOn(authority.folders, "readDirectory").mockImplementation((_path, _options, signal) => {
      signals.push(signal!);
      return new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(new Error("stopped")));
      });
    });
    return signals;
  }

  it("carries a cancellation across local IPC", async () => {
    const authority = openAuthority();
    const signals = holdReads(authority);
    const client = await connect(authority);
    const controller = new AbortController();
    const reading = client.call("readDirectory", { path: folder }, { signal: controller.signal });
    const other = client.call("readDirectory", { path: root }).catch(() => "disconnected");
    await vi.waitFor(() => expect(signals.length).toBe(2));

    controller.abort();
    await expect(reading).rejects.toMatchObject({ code: "request_cancelled" });
    await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true));
    expect(signals[1]!.aborted).toBe(false);

    client.close();
    await vi.waitFor(() => expect(signals[1]!.aborted).toBe(true));
    expect(await other).toBe("disconnected");
  });

  function connectDirectPort(authority: AuthorityService): AuthorityPortClient {
    const channel = new MessageChannel();
    const authorityPort: AuthorityMessagePort = {
      postMessage: (message) => channel.port1.postMessage(message),
      on(
        event: "message" | "close",
        listener: ((event: { readonly data?: unknown }) => void) | (() => void),
      ) {
        if (event === "message") {
          channel.port1.on("message", (data: unknown) =>
            (listener as (event: { readonly data?: unknown }) => void)({ data }),
          );
        } else {
          channel.port1.on("close", listener as () => void);
        }
      },
      start: () => channel.port1.start(),
      close: () => channel.port1.close(),
    };
    const preloadPort: PreloadMessagePort = {
      addEventListener(_type, listener) {
        channel.port2.on("message", (data: unknown) => listener({ data }));
      },
      postMessage: (message) => channel.port2.postMessage(message),
      start: () => channel.port2.start(),
      close: () => channel.port2.close(),
    };
    const session = attachRendererPortSession({
      authority,
      port: authorityPort,
      allowedMethods: new Set<string>(FORWARDED_AUTHORITY_METHODS),
      dispatch: dispatchAuthorityMethod,
    });
    const portClient = new AuthorityPortClient();
    portClient.attachPort(preloadPort);
    cleanups.push(() => {
      session.close();
      channel.port1.close();
      channel.port2.close();
    });
    return portClient;
  }

  it("carries a cancellation from the file tree through the window bridge", async () => {
    const authority = openAuthority();
    const signals = holdReads(authority);
    const portClient = connectDirectPort(authority);
    const bridge = createDirectoryBridge({
      readDirectory: (params, options) =>
        portClient.call("readDirectory", params, options) as Promise<ReadDirectoryResult>,
      cancelAuthorityCall: (cancellationId) => portClient.cancel(cancellationId),
      watchDirectory: () => Promise.resolve(),
      unwatchDirectory: () => Promise.resolve(),
    });
    const model = new FileTreeModel(bridge, () => undefined);
    const opening = model.setRoot(folder);
    await vi.waitFor(() => expect(signals.length).toBe(1));
    await model.setRoot(undefined);
    await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true));
    await opening;
  });

  it("resolves cancelled IPC calls with a tagged sentinel instead of throwing to Electron", async () => {
    const authority = openAuthority();
    const signals = holdReads(authority);
    const portClient = connectDirectPort(authority);
    await portClient.cancel("");
    await portClient.cancel(123);

    const pending = portClient.call(
      "readDirectory",
      { path: folder },
      { cancellationId: "silent-1" },
    );
    await vi.waitFor(() => expect(signals.length).toBe(1));
    await portClient.cancel("silent-1");
    expect(await pending).toEqual({ [CANCELLED_IPC_RESULT_TAG]: true });
  });
});

describe("remembering expanded folders", () => {
  it("restores them in a new session, per folder", async () => {
    await fs.mkdir(path.join(folder, "a", "inner"), { recursive: true });
    await createFiles(["z.txt", path.join("a", "a.txt"), path.join("a", "inner", "deep.txt")]);

    const openTree = async (act: (model: FileTreeModel) => Promise<void>): Promise<void> => {
      const authority = openAuthority();
      const client = await connect(authority);
      const record = await client.call("openFolder", { path: folder });
      const bridge = createDirectoryBridge({
        readDirectory: (params) => client.call("readDirectory", params),
        watchDirectory: () => Promise.resolve(),
        unwatchDirectory: () => Promise.resolve(),
        cancelAuthorityCall: () => Promise.resolve(),
      });
      const model: FileTreeModel = new FileTreeModel(
        bridge,
        () => undefined,
        () => expandedFolders.saveSoon(),
      );
      const expandedFolders = new ExpandedFolders(
        {
          getExpandedPaths: (params) => client.call("getExpandedPaths", params),
          saveExpandedPaths: (params) => client.call("saveExpandedPaths", params),
        },
        model,
      );
      await expandedFolders.openFolder(record);
      await act(model);
      const expected = model.getExpandedPaths();
      await vi.waitFor(() =>
        expect(authority.folders.getExpandedPaths(record.folderId)).toEqual(expected),
      );
      await expandedFolders.openFolder(undefined);
    };

    await openTree(async (model) => {
      expect(model.getExpandedPaths()).toEqual([]);
      await model.toggleDirectory(path.join(folder, "a"));
      await model.toggleDirectory(path.join(folder, "a", "inner"));
    });
    await openTree(async (model) => {
      expect(model.getExpandedPaths()).toEqual(["a", "a/inner"]);
      expect(model.getRowCount()).toBe(5);
      model.collapseDirectory(path.join(folder, "a"));
    });
    await openTree(async (model) => {
      expect(model.getExpandedPaths()).toEqual([]);
    });
  });

  it("refuses paths for a folder that was never opened", () => {
    const authority = openAuthority();
    expect(() => authority.folders.saveExpandedPaths("unknown", ["a"])).toThrow(
      "Folder is not open",
    );
  });
});
