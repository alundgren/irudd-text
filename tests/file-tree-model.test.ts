import { describe, expect, it } from "vite-plus/test";
import type { DirectoryEntry, ReadDirectoryResult } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import {
  FileTreeModel,
  type DirectoryReaderBridge,
} from "../apps/desktop/src/renderer/file-tree/file-tree-model.ts";
import type { FileTreeRow } from "../apps/desktop/src/renderer/file-tree/tree-rows.ts";

type Listing = readonly string[] | { readonly linkTo: string };

interface HeldRead {
  readonly path: string;
  readonly signal: AbortSignal | undefined;
  readonly release: () => void;
  readonly fail: (message: string) => void;
}

function describeRow(row: FileTreeRow): string {
  return row.kind === "entry" ? `${row.depth}:${row.names.join("/")}` : `${row.depth}:${row.text}`;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
}

class FakeDisk implements DirectoryReaderBridge {
  readonly directories = new Map<string, Listing>();
  readonly reads: string[] = [];
  readonly watched = new Set<string>();
  readonly held: HeldRead[] = [];
  readonly failures = new Map<string, string>();
  pageSize = 1_000;
  holdReads = false;
  mostReadsAtOnce = 0;
  private readsRunning = 0;

  constructor(directories: Readonly<Record<string, Listing>>) {
    for (const [path, listing] of Object.entries(directories)) {
      this.directories.set(path, listing);
    }
  }

  readonly readDirectory: DirectoryReaderBridge["readDirectory"] = async (params, signal) => {
    this.reads.push(params.cursor === undefined ? params.path : `${params.path}@${params.cursor}`);
    this.readsRunning++;
    this.mostReadsAtOnce = Math.max(this.mostReadsAtOnce, this.readsRunning);
    try {
      await this.waitForRelease(params.path, signal);
      const failure = this.failures.get(params.path);
      if (failure !== undefined) {
        throw new Error(failure);
      }
      return this.listPage(params.path, Number(params.cursor ?? 0));
    } finally {
      this.readsRunning--;
    }
  };

  readonly watchDirectory: DirectoryReaderBridge["watchDirectory"] = async ({ path }) => {
    const resolved = this.resolve(path);
    this.watched.add(resolved);
    return { path: resolved };
  };

  readonly unwatchDirectory: DirectoryReaderBridge["unwatchDirectory"] = async ({ path }) => {
    this.watched.delete(this.resolve(path));
  };

  private waitForRelease(path: string, signal: AbortSignal | undefined): Promise<void> {
    if (!this.holdReads) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      this.held.push({
        path,
        signal,
        release: resolve,
        fail: (message) => reject(new Error(message)),
      });
    });
  }

  private resolve(path: string): string {
    for (const [directory, listing] of this.directories) {
      if ("linkTo" in listing && (path === directory || path.startsWith(`${directory}/`))) {
        return this.resolve(`${listing.linkTo}${path.slice(directory.length)}`);
      }
    }
    return path;
  }

  private listPage(requestedPath: string, start: number): ReadDirectoryResult {
    const path = this.resolve(requestedPath);
    const names = this.directories.get(path);
    if (!names || "linkTo" in names) {
      throw new Error(`No such directory: ${path}`);
    }
    const end = start + this.pageSize;
    return {
      path,
      uri: `file://${path}` as DocumentUri,
      entries: names.slice(start, end).map((name) => this.toEntry(path, name)),
      totalEntries: names.length,
      truncated: end < names.length,
      ...(end < names.length ? { nextCursor: String(end) } : {}),
    };
  }

  private toEntry(directory: string, listedName: string): DirectoryEntry {
    const name = listedName.replace(/\/$/, "");
    const path = `${directory}/${name}`;
    const listing = this.directories.get(path);
    return {
      name,
      path,
      uri: `file://${path}` as DocumentUri,
      kind: listedName.endsWith("/") ? "directory" : "file",
      isSymlink: listing !== undefined && "linkTo" in listing,
    };
  }
}

function openTree(disk: FakeDisk): {
  readonly model: FileTreeModel;
  readonly rows: () => string[];
} {
  const model = new FileTreeModel(disk, () => undefined);
  return { model, rows: () => model.getRows().map(describeRow) };
}

describe("lazy loading and live watching", () => {
  it("loads only what is expanded, unwatches descendants on collapse, and prunes removed folders", async () => {
    const disk = new FakeDisk({
      "/proj": ["src/", "README.md"],
      "/proj/src": ["utils/", "main.ts"],
      "/proj/src/utils": ["math.ts"],
    });
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    expect(disk.reads).toEqual(["/proj"]);
    expect([...disk.watched]).toEqual(["/proj"]);
    expect(rows()).toEqual(["0:src", "0:README.md"]);

    await model.toggleDirectory("/proj/src");
    await model.toggleDirectory("/proj/src/utils");
    expect(disk.reads).toEqual(["/proj", "/proj/src", "/proj/src/utils"]);
    expect([...disk.watched].sort()).toEqual(["/proj", "/proj/src", "/proj/src/utils"]);
    expect(rows()).toEqual(["0:src", "1:utils", "2:math.ts", "1:main.ts", "0:README.md"]);

    disk.directories.set("/proj/src", ["main.ts"]);
    model.handleDirectoryChanged("/proj/src");
    await settle();
    expect([...disk.watched].sort()).toEqual(["/proj", "/proj/src"]);
    expect(rows()).toEqual(["0:src", "1:main.ts", "0:README.md"]);

    model.collapseDirectory("/proj/src");
    expect([...disk.watched]).toEqual(["/proj"]);
    model.dispose();
    expect([...disk.watched]).toEqual([]);
  });

  it("cancels a read when its folder is collapsed and ignores the late answer", async () => {
    const disk = new FakeDisk({ "/proj": ["slow/"], "/proj/slow": ["late.txt"] });
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    disk.holdReads = true;
    const expanding = model.toggleDirectory("/proj/slow");
    expect(rows()).toEqual(["0:slow", "1:Loading..."]);

    model.collapseDirectory("/proj/slow");
    expect(disk.held[0]?.signal?.aborted).toBe(true);
    disk.held[0]?.release();
    await expanding;
    expect(rows()).toEqual(["0:slow"]);
  });

  it("cancels every read when the root changes", async () => {
    const disk = new FakeDisk({ "/a": ["x.txt"], "/b": ["y.txt"] });
    const { model, rows } = openTree(disk);
    disk.holdReads = true;
    const openingFirst = model.setRoot("/a");
    disk.holdReads = false;
    await model.setRoot("/b");
    expect(disk.held[0]?.signal?.aborted).toBe(true);
    disk.held[0]?.release();
    await openingFirst;
    expect(rows()).toEqual(["0:y.txt"]);
    expect([...disk.watched]).toEqual(["/b"]);
  });

  it("stops a watch that only finished starting after its folder was collapsed", async () => {
    const disk = new FakeDisk({ "/proj": ["src/", "a.txt"], "/proj/src": ["b.txt"] });
    const { model } = openTree(disk);
    await model.setRoot("/proj");
    const expanding = model.toggleDirectory("/proj/src");
    model.collapseDirectory("/proj/src");
    await expanding;
    await settle();
    expect([...disk.watched]).toEqual(["/proj"]);
  });

  it("shows a failed read and tries again on request", async () => {
    const disk = new FakeDisk({ "/proj": ["src/", "a.txt"], "/proj/src": ["b.txt"] });
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    disk.failures.set("/proj/src", "Access denied");
    await model.toggleDirectory("/proj/src");
    expect(rows()).toEqual(["0:src", "1:Access denied (click to try again)", "0:a.txt"]);

    disk.failures.clear();
    await model.retry("/proj/src");
    expect(rows()).toEqual(["0:src", "1:b.txt", "0:a.txt"]);
  });
});

describe("refreshing a folder", () => {
  it("keeps untouched expanded folders without reading them again", async () => {
    const disk = new FakeDisk({
      "/proj": ["keep/", "remove/", "z.txt"],
      "/proj/keep": ["inner/", "k.txt"],
      "/proj/keep/inner": ["deep.txt"],
      "/proj/remove": ["r.txt"],
    });
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    await model.toggleDirectory("/proj/keep");
    await model.toggleDirectory("/proj/keep/inner");
    await model.toggleDirectory("/proj/remove");
    disk.reads.length = 0;

    disk.directories.set("/proj", ["added/", "keep/", "a.txt", "z.txt"]);
    model.handleDirectoryChanged("/proj");
    await settle();

    expect(disk.reads).toEqual(["/proj"]);
    expect(rows()).toEqual([
      "0:added",
      "0:keep",
      "1:inner",
      "2:deep.txt",
      "1:k.txt",
      "0:a.txt",
      "0:z.txt",
    ]);
    expect([...disk.watched].sort()).toEqual(["/proj", "/proj/keep", "/proj/keep/inner"]);
    expect(model.getExpandedPaths()).toEqual(["keep", "keep/inner"]);
  });

  it("does not redraw when nothing changed", async () => {
    const disk = new FakeDisk({ "/proj": ["a.txt"] });
    let changes = 0;
    const model = new FileTreeModel(disk, () => {
      changes++;
    });
    await model.setRoot("/proj");
    changes = 0;
    await model.refreshExpanded();
    expect(disk.reads).toEqual(["/proj", "/proj"]);
    expect(changes).toBe(0);
  });

  it("answers changes that arrive during a read with one more read", async () => {
    const disk = new FakeDisk({ "/proj": ["a.txt"] });
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    disk.holdReads = true;
    model.handleDirectoryChanged("/proj");
    disk.directories.set("/proj", ["a.txt", "b.txt"]);
    model.handleDirectoryChanged("/proj");
    model.handleDirectoryChanged("/proj");
    disk.holdReads = false;
    disk.held[0]?.release();
    await settle();
    expect(disk.reads).toEqual(["/proj", "/proj", "/proj"]);
    expect(rows()).toEqual(["0:a.txt", "0:b.txt"]);
  });
});

describe("reading a large folder page by page", () => {
  const names = Array.from({ length: 10 }, (_, index) => `f${index}.txt`);

  it("shows how much is loaded, appends pages, and keeps them after a refresh", async () => {
    const disk = new FakeDisk({ "/proj": names });
    disk.pageSize = 4;
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    expect(model.getRowCount()).toBe(5);
    expect(rows().at(-1)).toBe("0:Loading more... (4 of 10)");
    expect(model.getRows()[0]).toMatchObject({ positionInSet: 1, setSize: 10 });

    await model.loadMore("/proj");
    expect(rows().at(-1)).toBe("0:Loading more... (8 of 10)");

    disk.directories.set("/proj", names.slice(1));
    await model.refreshExpanded();
    expect(model.getRowCount()).toBe(9);
    expect(rows()[0]).toBe("0:f1.txt");

    await model.loadMore("/proj");
    expect(rows()).toEqual(names.slice(1).map((name) => `0:${name}`));
  });

  it("asks for a redraw when a page was wanted during a refresh that changed nothing", async () => {
    const disk = new FakeDisk({ "/proj": names });
    disk.pageSize = 4;
    let changes = 0;
    const model = new FileTreeModel(disk, () => {
      changes++;
    });
    await model.setRoot("/proj");
    changes = 0;
    disk.holdReads = true;
    const refreshing = model.refreshExpanded();
    await model.loadMore("/proj");
    disk.holdReads = false;
    disk.held[0]?.release();
    await refreshing;
    expect(changes).toBe(1);
  });

  it("offers to try again when a further page fails", async () => {
    const disk = new FakeDisk({ "/proj": names });
    disk.pageSize = 6;
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    disk.failures.set("/proj", "Disconnected");
    await model.loadMore("/proj");
    expect(rows().at(-1)).toBe("0:Disconnected (click to try again)");
    disk.failures.clear();
    await model.retry("/proj");
    expect(rows()).toEqual(names.map((name) => `0:${name}`));
  });
});

describe("restoring expanded folders", () => {
  const directories = {
    "/proj": ["a/", "b/", "z.txt"],
    "/proj/a": ["inner/", "a.txt"],
    "/proj/a/inner": ["deep.txt"],
    "/proj/b": ["b.txt"],
  };

  it("reopens saved folders one level at a time and drops the ones that are gone", async () => {
    const disk = new FakeDisk(directories);
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj", {
      expandedPaths: Promise.resolve(["a", "b", "gone", "a/inner", "gone/child"]),
    });
    expect(disk.reads).toEqual(["/proj", "/proj/a", "/proj/b", "/proj/a/inner"]);
    expect(rows()).toEqual([
      "0:a",
      "1:inner",
      "2:deep.txt",
      "1:a.txt",
      "0:b",
      "1:b.txt",
      "0:z.txt",
    ]);
    expect(model.getExpandedPaths()).toEqual(["a", "b", "a/inner"]);
  });

  it("opens the folders above a file, reading on until the file is listed", async () => {
    const disk = new FakeDisk({
      ...directories,
      "/proj/a/inner": Array.from({ length: 7 }, (_, index) => `f${index}.txt`),
    });
    disk.pageSize = 3;
    const { model } = openTree(disk);
    const opening = model.setRoot("/proj");
    const rowIndex = await model.openFoldersAbove(["a", "inner", "f6.txt"]);
    await opening;
    const row = model.getRows()[rowIndex!]!;
    expect(describeRow(row)).toBe("2:f6.txt");
    expect(model.getExpandedPaths()).toEqual(["a", "a/inner"]);
    expect(await model.openFoldersAbove(["a", "gone", "f6.txt"])).toBeUndefined();
    expect(await model.openFoldersAbove(["a", "gone.txt"])).toBeUndefined();
  });

  it("leaves a folder closed when the user closes it during the restore", async () => {
    const disk = new FakeDisk(directories);
    const { model, rows } = openTree(disk);
    const saved = Promise.withResolvers<readonly string[]>();
    const opening = model.setRoot("/proj", { expandedPaths: saved.promise });
    await settle();
    disk.holdReads = true;
    saved.resolve(["a", "a/inner"]);
    await settle();
    model.collapseDirectory("/proj/a");
    disk.held[0]?.release();
    await opening;
    expect(rows()).toEqual(["0:a", "0:b", "0:z.txt"]);
  });

  it("reads further pages to find a saved folder", async () => {
    const disk = new FakeDisk({
      "/proj": ["d0/", "d1/", "d2/", "d3/", "f.txt"],
      "/proj/d3": ["found.txt"],
    });
    disk.pageSize = 2;
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj", { expandedPaths: Promise.resolve(["d3"]) });
    expect(rows()).toEqual([
      "0:d0",
      "0:d1",
      "0:d2",
      "0:d3",
      "1:found.txt",
      "0:Loading more... (4 of 5)",
    ]);
  });

  it("limits how many folders are read at once", async () => {
    const folderNames = Array.from({ length: 40 }, (_, index) => `d${index}`);
    const disk = new FakeDisk({
      "/proj": folderNames.map((name) => `${name}/`),
      ...Object.fromEntries(folderNames.map((name) => [`/proj/${name}`, ["f.txt"]])),
    });
    const { model } = openTree(disk);
    await model.setRoot("/proj", { expandedPaths: Promise.resolve(folderNames) });
    expect(model.getRowCount()).toBe(80);
    expect(disk.mostReadsAtOnce).toBe(8);
  });
});

describe("joining chains of single folders", () => {
  const directories = {
    "/proj": ["src/", "z.txt"],
    "/proj/src": ["main/"],
    "/proj/src/main": ["java/"],
    "/proj/src/main/java": ["App.java", "Util.java"],
  };

  it("opens the whole chain at once, shows one row, and keeps real folders watched", async () => {
    const disk = new FakeDisk(directories);
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    expect(rows()).toEqual(["0:src", "0:z.txt"]);

    await model.toggleDirectory("/proj/src");
    expect(rows()).toEqual(["0:src/main/java", "1:App.java", "1:Util.java", "0:z.txt"]);
    expect(model.getRows()[0]).toMatchObject({
      key: "/proj/src",
      path: "/proj/src/main/java",
      expanded: true,
    });
    expect([...disk.watched].sort()).toEqual([
      "/proj",
      "/proj/src",
      "/proj/src/main",
      "/proj/src/main/java",
    ]);
    expect(model.getExpandedPaths()).toEqual(["src", "src/main", "src/main/java"]);
    expect(model.indexOfPath("/proj/src/main")).toBe(0);
    expect(model.indexOfPath("/proj/src/main/java/Util.java")).toBe(2);
  });

  it("collapses and reopens the chain from its one row", async () => {
    const disk = new FakeDisk(directories);
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    await model.toggleDirectory("/proj/src");
    await model.toggleDirectory("/proj/src/main/java");
    expect(rows()).toEqual(["0:src/main/java", "0:z.txt"]);
    expect([...disk.watched]).toEqual(["/proj"]);
    await model.toggleDirectory("/proj/src/main/java");
    expect(rows()).toEqual(["0:src/main/java", "1:App.java", "1:Util.java", "0:z.txt"]);
  });

  it("splits the row when a middle folder gains a file and joins it again when the file goes", async () => {
    const disk = new FakeDisk(directories);
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    await model.toggleDirectory("/proj/src");
    disk.directories.set("/proj/src/main", ["java/", "notes.txt"]);
    model.handleDirectoryChanged("/proj/src/main");
    await settle();
    expect(rows()).toEqual([
      "0:src/main",
      "1:java",
      "2:App.java",
      "2:Util.java",
      "1:notes.txt",
      "0:z.txt",
    ]);
    disk.directories.set("/proj/src/main", ["java/"]);
    model.handleDirectoryChanged("/proj/src/main");
    await settle();
    expect(rows()).toEqual(["0:src/main/java", "1:App.java", "1:Util.java", "0:z.txt"]);
  });

  it("never follows a link, so a folder linking to itself opens one level at a time", async () => {
    const disk = new FakeDisk({ "/proj": ["loop/"], "/proj/loop": { linkTo: "/proj" } });
    const { model, rows } = openTree(disk);
    await model.setRoot("/proj");
    await model.toggleDirectory("/proj/loop");
    expect(rows()).toEqual(["0:loop", "1:loop"]);
    await model.toggleDirectory("/proj/loop/loop");
    expect(rows()).toEqual(["0:loop", "1:loop", "2:loop"]);
    expect([...disk.watched]).toEqual(["/proj"]);

    model.collapseDirectory("/proj/loop");
    expect(rows()).toEqual(["0:loop"]);
    expect([...disk.watched]).toEqual(["/proj"]);
  });

  it("stops opening an endless chain of real folders", async () => {
    const disk = new FakeDisk({ "/proj": ["d/", "z.txt"] });
    let path = "/proj";
    for (let level = 0; level < 100; level++) {
      path += "/d";
      disk.directories.set(path, ["d/"]);
    }
    const { model } = openTree(disk);
    await model.setRoot("/proj");
    await model.toggleDirectory("/proj/d");
    expect(disk.reads.length).toBe(33);
    expect(model.getRowCount()).toBe(2);
  });
});

describe("reading only the visible rows", () => {
  function pickRandom(seed: number): (limit: number) => number {
    let state = seed;
    return (limit) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state / 2_147_483_648) * limit);
    };
  }

  function addRandomFolders(
    disk: FakeDisk,
    path: string,
    levelsLeft: number,
    random: (limit: number) => number,
  ): void {
    const folderCount = levelsLeft === 0 ? 0 : random(4);
    const folders = Array.from({ length: folderCount }, (_, index) => `d${index}`);
    const files = Array.from({ length: random(3) }, (_, index) => `f${index}.txt`);
    disk.directories.set(path, [...folders.map((name) => `${name}/`), ...files]);
    for (const folder of folders) {
      addRandomFolders(disk, `${path}/${folder}`, levelsLeft - 1, random);
    }
  }

  function listRowsByWalking(disk: FakeDisk, model: FileTreeModel): readonly string[] {
    const expanded = new Set(model.getExpandedPaths().map((path) => `/proj/${path}`));
    const loaded = new Set(disk.reads);
    const walk = (directory: string, depth: number): string[] => {
      const names = disk.directories.get(directory) as readonly string[];
      if (names.length === 0) {
        return [`${depth}:(empty folder)`];
      }
      return names.flatMap((listedName) => {
        let label = listedName.replace(/\/$/, "");
        let path = `${directory}/${label}`;
        for (;;) {
          const listing = loaded.has(path) ? (disk.directories.get(path) as readonly string[]) : [];
          const only = listing.length === 1 ? listing[0]! : "";
          if (!only.endsWith("/")) {
            break;
          }
          label += `/${only.slice(0, -1)}`;
          path += `/${only.slice(0, -1)}`;
        }
        return [`${depth}:${label}`, ...(expanded.has(path) ? walk(path, depth + 1) : [])];
      });
    };
    return walk("/proj", 0);
  }

  it("matches a plain walk of the whole tree after random changes", async () => {
    for (let seed = 1; seed <= 25; seed++) {
      const random = pickRandom(seed);
      const disk = new FakeDisk({});
      addRandomFolders(disk, "/proj", 5, random);
      const { model, rows } = openTree(disk);
      await model.setRoot("/proj");
      for (let step = 0; step < 25; step++) {
        const folders = model
          .getRows()
          .filter((row) => row.kind === "entry" && row.entry.kind === "directory");
        const target = folders[random(folders.length)];
        if (target?.kind === "entry" && random(5) > 0) {
          await model.toggleDirectory(target.path);
        } else {
          await model.refreshExpanded();
        }
        const everyRow = rows();
        expect(everyRow).toEqual(listRowsByWalking(disk, model));
        expect(model.getRowCount()).toBe(everyRow.length);
        const start = random(everyRow.length + 1);
        const end = start + random(6);
        expect(model.getRows(start, end).map(describeRow)).toEqual(everyRow.slice(start, end));
        for (const [index, row] of model.getRows().entries()) {
          expect(model.indexOfRow(row)).toBe(index);
          const located = model.getRowWithAncestors(index)!;
          expect(located.row).toEqual(row);
          expect(located.ancestors.map((ancestor) => ancestor.row.depth)).toEqual(
            Array.from({ length: row.depth }, (_, depth) => depth),
          );
        }
      }
    }
  });

  it("reads a slice from the middle of a huge folder without building every row", async () => {
    const files = Array.from({ length: 200_000 }, (_, index) => `f${index}.txt`);
    const disk = new FakeDisk({
      "/proj": ["big/", "last.txt"],
      "/proj/big": ["sub/", ...files],
      "/proj/big/sub": files.slice(0, 1_000),
    });
    disk.pageSize = 300_000;
    const { model } = openTree(disk);
    await model.setRoot("/proj");
    await model.toggleDirectory("/proj/big");
    await model.toggleDirectory("/proj/big/sub");
    expect(model.getRowCount()).toBe(201_003);
    const startedAt = performance.now();
    for (let round = 0; round < 200; round++) {
      const start = round * 1_000;
      expect(model.getRows(start, start + 50).length).toBe(50);
    }
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(model.getRows(201_002).map(describeRow)).toEqual(["0:last.txt"]);
    expect(model.getRows(150_000, 150_001).map(describeRow)).toEqual(["1:f148998.txt"]);
  });

  it("keeps a shared canonical watch alive when a symlinked copy collapses before its first read returns", async () => {
    const disk = new FakeDisk({
      "/proj": ["data/", "link/"],
      "/proj/data": ["a.txt"],
      "/proj/link": { linkTo: "/proj/data" },
    });
    const watchedCanonical = new Set<string>();
    let releaseLinkRead: (() => void) | undefined;
    const bridge: DirectoryReaderBridge = {
      readDirectory: async (params, signal) => {
        if (params.path === "/proj/link") {
          await new Promise<void>((resolve) => {
            releaseLinkRead = resolve;
          });
        }
        return disk.readDirectory(params, signal);
      },
      watchDirectory: async ({ path }) => {
        const canonical = path === "/proj/link" ? "/proj/data" : path;
        watchedCanonical.add(canonical);
        return { path: canonical };
      },
      unwatchDirectory: async ({ path }) => {
        watchedCanonical.delete(path);
      },
    };

    const model = new FileTreeModel(bridge, () => undefined);
    await model.setRoot("/proj");
    await model.toggleDirectory("/proj/data");
    expect(watchedCanonical.has("/proj/data")).toBe(true);

    const openingLink = model.toggleDirectory("/proj/link");
    await settle();
    model.collapseDirectory("/proj/link");
    releaseLinkRead?.();
    await openingLink;
    await settle();

    expect(watchedCanonical.has("/proj/data")).toBe(true);
    model.dispose();
  });

  it("holds back shared watch releases while another watch reply is still pending", async () => {
    const disk = new FakeDisk({
      "/proj": ["data/", "link/"],
      "/proj/data": ["a.txt"],
      "/proj/link": { linkTo: "/proj/data" },
    });
    const watchedCanonical = new Set<string>();
    const pendingWatches: Array<{ readonly path: string; readonly resolve: () => void }> = [];
    const bridge: DirectoryReaderBridge = {
      readDirectory: (params, signal) => disk.readDirectory(params, signal),
      watchDirectory: ({ path }) => {
        const canonical = path === "/proj/link" ? "/proj/data" : path;
        if (path === "/proj/link") {
          return new Promise((resolve) => {
            pendingWatches.push({
              path,
              resolve: () => {
                watchedCanonical.add(canonical);
                resolve({ path: canonical });
              },
            });
          });
        }
        watchedCanonical.add(canonical);
        return Promise.resolve({ path: canonical });
      },
      unwatchDirectory: async ({ path }) => {
        watchedCanonical.delete(path);
      },
    };

    const model = new FileTreeModel(bridge, () => undefined);
    await model.setRoot("/proj");

    const firstOpen = model.toggleDirectory("/proj/link");
    model.collapseDirectory("/proj/link");
    const reopen = model.toggleDirectory("/proj/link");
    expect(pendingWatches).toHaveLength(2);
    pendingWatches[0]!.resolve();
    await settle();
    pendingWatches[1]!.resolve();
    await Promise.all([firstOpen, reopen]);
    await settle();
    expect(watchedCanonical.has("/proj/data")).toBe(true);

    model.collapseDirectory("/proj/link");
    await settle();
    expect(watchedCanonical.has("/proj/data")).toBe(false);

    pendingWatches.length = 0;
    await model.toggleDirectory("/proj/data");
    expect(watchedCanonical.has("/proj/data")).toBe(true);

    const openLink = model.toggleDirectory("/proj/link");
    expect(pendingWatches).toHaveLength(1);
    model.collapseDirectory("/proj/data");
    await settle();
    expect(watchedCanonical.has("/proj/data")).toBe(true);

    pendingWatches[0]!.resolve();
    await openLink;
    await settle();
    expect(watchedCanonical.has("/proj/data")).toBe(true);

    model.dispose();
    await settle();
    expect(watchedCanonical.has("/proj/data")).toBe(false);
  });

  it("collapses an individual segment inside an expanded joined chain without collapsing its parent", async () => {
    const disk = new FakeDisk({
      "/proj": ["src/"],
      "/proj/src": ["main/"],
      "/proj/src/main": ["java/"],
      "/proj/src/main/java": ["App.java"],
    });
    const { model } = openTree(disk);
    await model.setRoot("/proj");
    await model.toggleDirectory("/proj/src");
    expect(model.getRows().map(describeRow)).toEqual(["0:src/main/java", "1:App.java"]);

    model.collapseDirectorySegment("/proj/src/main");
    expect(model.getRows().map(describeRow)).toEqual(["0:src/main"]);
    expect(model.getExpandedPaths()).toEqual(["src"]);

    await model.toggleDirectory("/proj/src/main");
    expect(model.getRows().map(describeRow)).toEqual(["0:src/main/java", "1:App.java"]);

    model.collapseDirectorySegment("/proj/src");
    expect(model.getRows().map(describeRow)).toEqual(["0:src"]);
    expect(model.getExpandedPaths()).toEqual([]);
  });
});
