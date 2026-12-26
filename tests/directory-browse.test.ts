import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { AuthorityService } from "@irudd-text/authority";
import { changeUntilSeen } from "../simulation/fakes/outside-changes.ts";

const tempRoots: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempRoots.push(dir);
  return dir;
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for directory browse condition.");
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("real filesystem directory browsing", () => {
  it("reads only one directory level lazily, includes dotfiles, empty folders, and .gitignore-listed files, skips atomic temp files, and sorts naturally dirs-first", async () => {
    const root = await makeTempDir("irudd-dir-read-");
    const workspace = path.join(root, "workspace");
    await fs.mkdir(path.join(workspace, "empty-dir"), { recursive: true });
    await fs.mkdir(path.join(workspace, "src", "nested"), { recursive: true });
    await fs.writeFile(path.join(workspace, ".gitignore"), "secret.env\nempty-dir/\n", "utf8");
    await fs.writeFile(path.join(workspace, "secret.env"), "KEY=1\n", "utf8");
    await fs.writeFile(path.join(workspace, ".env"), "LOCAL=1\n", "utf8");
    await fs.writeFile(path.join(workspace, "file10.txt"), "ten\n", "utf8");
    await fs.writeFile(path.join(workspace, "file2.txt"), "two\n", "utf8");
    await fs.writeFile(path.join(workspace, ".irudd-tmp-99-abc"), "temp\n", "utf8");
    await fs.writeFile(path.join(workspace, "src", "nested", "deep.txt"), "deep\n", "utf8");

    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      const top = await authority.folders.readDirectory(workspace);
      expect(top.truncated).toBe(false);
      expect(top.entries.map((entry) => [entry.name, entry.kind])).toEqual([
        ["empty-dir", "directory"],
        ["src", "directory"],
        [".env", "file"],
        [".gitignore", "file"],
        ["file2.txt", "file"],
        ["file10.txt", "file"],
        ["secret.env", "file"],
      ]);

      const emptyListing = await authority.folders.readDirectory(path.join(workspace, "empty-dir"));
      expect(emptyListing.entries).toEqual([]);

      const limited = await authority.folders.readDirectory(workspace, { limit: 3 });
      expect(limited.entries.length).toBe(3);
      expect(limited.truncated).toBe(true);
    } finally {
      await authority.close();
    }
  });

  it("classifies symlinks safely when the OS permits creating them", async () => {
    const root = await makeTempDir("irudd-dir-symlink-");
    const workspace = path.join(root, "workspace");
    const targetDir = path.join(root, "external-dir");
    const targetFile = path.join(root, "external.txt");
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(targetDir, { recursive: true });
    await fs.writeFile(targetFile, "hello\n", "utf8");

    let symlinksSupported = true;
    try {
      await fs.symlink(targetDir, path.join(workspace, "link-dir"), "junction");
      await fs.symlink(targetFile, path.join(workspace, "link-file"));
      await fs.symlink(path.join(root, "does-not-exist"), path.join(workspace, "broken-link"));
    } catch {
      symlinksSupported = false;
    }

    if (!symlinksSupported) {
      return;
    }

    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      const listing = await authority.folders.readDirectory(workspace);
      const byName = new Map(listing.entries.map((entry) => [entry.name, entry]));
      expect(byName.get("link-dir")?.kind).toBe("directory");
      expect(byName.get("link-dir")?.isSymlink).toBe(true);
      expect(byName.get("link-file")?.kind).toBe("file");
      expect(byName.get("link-file")?.isSymlink).toBe(true);
      expect(byName.get("broken-link")?.kind).toBe("other");
      expect(byName.get("broken-link")?.isSymlink).toBe(true);
    } finally {
      await authority.close();
    }
  });

  it("watches only subscribed directories, ignores unexpanded churn, and never locks watched subdirectories on Windows", async () => {
    const root = await makeTempDir("irudd-dir-watch-");
    const workspace = path.join(root, "workspace");
    const expandedDir = path.join(workspace, "expanded");
    const collapsedDir = path.join(workspace, "collapsed");
    await fs.mkdir(expandedDir, { recursive: true });
    await fs.mkdir(collapsedDir, { recursive: true });

    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      watcherDebounceMs: 25,
    });
    const changedDirs: string[] = [];
    const unsubscribe = authority.subscribe((event) => {
      if (event.kind === "directory_changed") {
        changedDirs.push(event.path);
      }
    });

    try {
      await authority.folders.open(workspace);
      await authority.folders.watchDirectory(workspace, workspace);
      await authority.folders.watchDirectory(expandedDir, workspace);

      await fs.writeFile(path.join(collapsedDir, "noise.txt"), "ignored\n", "utf8");
      await changeUntilSeen(
        () => fs.writeFile(path.join(expandedDir, "created.txt"), "live\n", "utf8"),
        () => changedDirs.includes(expandedDir),
      );
      expect(changedDirs).not.toContain(collapsedDir);

      const renamedDir = path.join(workspace, "expanded-renamed");
      await fs.rename(expandedDir, renamedDir);
      await waitForCondition(() => changedDirs.includes(workspace));

      authority.folders.unwatchDirectory(expandedDir);
      authority.folders.unwatchDirectory(workspace);
    } finally {
      unsubscribe();
      await authority.close();
    }
  });

  it("lists every file for going to one by name, nearest first and generated folders last", async () => {
    const root = await makeTempDir("irudd-names-");
    const folder = path.join(root, "work");
    const files = ["node_modules/a/index.js", "src/deep/b.ts", ".gitignore", "ignored.log"];
    for (const file of files) {
      await fs.mkdir(path.dirname(path.join(folder, file)), { recursive: true });
      await fs.writeFile(path.join(folder, file), "*.log\n", "utf8");
    }
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      expect(await authority.folders.listFolderFiles(folder)).toEqual({
        paths: [".gitignore", "ignored.log", "src/deep/b.ts", "node_modules/a/index.js"],
        truncated: false,
      });
      expect(await authority.folders.listFolderFiles(folder, 3)).toEqual({
        paths: [".gitignore", "ignored.log", "src/deep/b.ts"],
        truncated: true,
      });
    } finally {
      await authority.close();
    }
  });

  it("matches pathToFileURL for filenames with tildes, spaces, and special ASCII characters", async () => {
    const root = await makeTempDir("irudd-uri-ascii-");
    const workspace = path.join(root, "workspace");
    await fs.mkdir(workspace, { recursive: true });
    const names = [
      "notes~",
      "backup~1.txt",
      "file with space.txt",
      "hash#name.txt",
      "percent%20.txt",
      "plus+comma,semi;.txt",
      "brackets[1](2){3}.txt",
      "normal_file-1.0.ts",
    ];
    for (const name of names) {
      await fs.writeFile(path.join(workspace, name), "x\n", "utf8");
    }
    const authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      enableDiskWatcher: false,
    });
    try {
      const listing = await authority.folders.readDirectory(workspace);
      for (const entry of listing.entries) {
        expect(entry.uri).toBe(pathToFileURL(entry.path).href);
      }
      const tildeEntry = listing.entries.find((entry) => entry.name === "notes~");
      expect(tildeEntry?.uri).toContain("notes%7E");
    } finally {
      await authority.close();
    }
  });
});
