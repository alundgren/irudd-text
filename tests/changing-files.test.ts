import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { HUMAN_ACTOR_ID, type DocumentUri } from "@irudd-text/core";
import {
  AuthorityService,
  filePathToDocumentUri,
  type AuthorityEvent,
  type AuthorityOptions,
} from "@irudd-text/authority";

const AGENT = "agent:helper";

let root: string;
let trash: string;
let authority: AuthorityService;
let events: AuthorityEvent[];

function startAuthority(options: Partial<AuthorityOptions> = {}): void {
  events = [];
  authority = new AuthorityService({
    stateDir: path.join(root, "state"),
    moveToTrash: (entryPath) => fs.rename(entryPath, path.join(trash, path.basename(entryPath))),
    ...options,
  });
  authority.subscribe((event) => events.push(event));
}

function type(uri: DocumentUri, rev: number, insert: string): number {
  const outcome = authority.applyRawChanges({
    uri,
    actorId: HUMAN_ACTOR_ID,
    baseRev: rev,
    changes: [{ from: 0, to: 0, insert }],
  });
  expect(outcome.applied).toBe(true);
  return outcome.rev;
}

const inFolder = (...names: readonly string[]): string => path.join(root, "work", ...names);
const read = (...names: readonly string[]): Promise<string> =>
  fs.readFile(inFolder(...names), "utf8");
const kinds = (): readonly string[] => events.map((event) => event.kind);

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-changing-")));
  trash = path.join(root, "trash");
  await fs.mkdir(inFolder("src", "deep"), { recursive: true });
  await fs.mkdir(trash);
  await fs.writeFile(inFolder("notes.txt"), "notes\n");
  await fs.writeFile(inFolder("src", "deep", "code.ts"), "code\n");
  startAuthority();
});

afterEach(async () => {
  await authority.close();
  await fs.rm(root, { recursive: true, force: true });
});

describe("making files and folders", () => {
  it("opens a new file and shows a new folder", async () => {
    authority.window.attach();
    const made = await authority.createFile(inFolder("src"), "new.ts", AGENT);
    expect(await read("src", "new.ts")).toBe("");
    expect(made.uri).toBe(filePathToDocumentUri(inFolder("src", "new.ts")));
    expect(authority.getEditorState().activeUri).toBe(made.uri);

    const folder = await authority.createFolder(inFolder(), "docs");
    expect(folder.path).toBe(inFolder("docs"));
    expect(events.at(-1)).toEqual({
      kind: "window_requested",
      requestId: expect.any(String),
      request: { kind: "show_in_file_list", place: { uri: folder.uri, kind: "open_folder" } },
    });
  });

  it("never replaces what is there and refuses names that are not one name", async () => {
    await expect(authority.createFile(inFolder(), "notes.txt", AGENT)).rejects.toMatchObject({
      code: "already_exists",
    });
    await expect(authority.createFolder(inFolder(), "src")).rejects.toMatchObject({
      code: "already_exists",
    });
    expect(await read("notes.txt")).toBe("notes\n");
    for (const name of ["", " ", "..", "a/b", "a\\b"]) {
      await expect(authority.createFile(inFolder(), name, AGENT)).rejects.toMatchObject({
        code: "invalid_target",
      });
    }
  });

  it.runIf(process.platform === "win32")("refuses names Windows would change", async () => {
    for (const name of ["ends.", "ends ", "a:b", "nul", "COM1.txt"]) {
      await expect(authority.createFile(inFolder(), name, AGENT)).rejects.toMatchObject({
        code: "invalid_target",
      });
    }
  });
});

describe("renaming", () => {
  it("keeps unsaved text, undo and the old address of a file in a renamed folder", async () => {
    const opened = await authority.openFile(inFolder("src", "deep", "code.ts"));
    const typed = type(opened.uri, opened.rev, "typed ");

    await authority.renameEntry(inFolder("src"), "lib");
    const movedUri = filePathToDocumentUri(inFolder("lib", "deep", "code.ts"));
    expect(authority.getEditorState()).toMatchObject({
      activeUri: movedUri,
      buffers: [{ uri: movedUri, loadId: opened.loadId, dirty: true }],
    });
    expect(kinds()).toContain("entry_moved");
    expect(kinds()).not.toContain("buffer_closed");

    type(opened.uri, typed, "late ");
    expect(authority.getBufferSnapshot(movedUri)?.content).toBe("late typed code\n");
    expect(await authority.saveBuffer(movedUri)).toMatchObject({ saved: true, uri: movedUri });
    expect(await read("lib", "deep", "code.ts")).toBe("late typed code\n");
    expect(authority.undo(movedUri).applied).toBe(true);
    await expect(fs.stat(inFolder("src"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("still notices changes on disk under the new name", async () => {
    await authority.close();
    const watched = new Map<string, () => void>();
    startAuthority({
      watchFile: (filePath, onChange) => {
        watched.set(filePath, onChange);
        return () => watched.delete(filePath);
      },
    });
    await authority.openFile(inFolder("notes.txt"));
    const renamed = await authority.renameEntry(inFolder("notes.txt"), "plans.txt");
    expect([...watched.keys()]).toEqual([renamed.path]);

    const contentNow = (): string | undefined => authority.getBufferSnapshot(renamed.uri)?.content;
    const isRead = new Promise<void>((resolve) => {
      authority.subscribe(() => {
        if (contentNow() === "from outside\n") {
          resolve();
        }
      });
    });
    await fs.writeFile(renamed.path, "from outside\n");
    watched.get(renamed.path)!();
    await isRead;
    expect(contentNow()).toBe("from outside\n");
  });

  it("brings unsaved text back under the new name after a restart", async () => {
    const opened = await authority.openFile(inFolder("notes.txt"));
    const typed = type(opened.uri, opened.rev, "one ");
    const renamed = await authority.renameEntry(inFolder("notes.txt"), "plans.txt");
    type(renamed.uri, typed, "two ");
    await authority.close();
    startAuthority();
    expect(authority.listUnsavedWork().map((work) => work.uri)).toEqual([renamed.uri]);
    expect((await authority.openFile(renamed.path)).recoveredFromStore).toBe(true);
    expect(authority.getBufferSnapshot(renamed.uri)?.content).toBe("two one notes\n");
  });

  it("frees the old address once the file is closed", async () => {
    const opened = await authority.openFile(inFolder("notes.txt"));
    const renamed = await authority.renameEntry(inFolder("notes.txt"), "plans.txt");
    authority.closeBuffer(opened.uri);
    await authority.openFile(renamed.path);
    expect(authority.getBufferSnapshot(opened.uri)).toBeUndefined();
  });

  it("renames in the arrangement of every folder, also the ones that are not open", async () => {
    const { uri } = await authority.openFile(inFolder("notes.txt"));
    const { folderId } = await authority.folders.open(inFolder());
    const sheets = [{ uri, view: "text" as const, stashed: true }];
    authority.desk.saveArrangement({
      folderId,
      sheets,
      shown: [uri],
      share: 0.5,
      activeUri: uri,
      drafts: [],
    });
    await authority.folders.open(inFolder("src"));
    const renamed = await authority.renameEntry(inFolder("notes.txt"), "plans.txt");
    expect(authority.desk.loadArrangement(folderId)).toMatchObject({
      sheets: [{ uri: renamed.uri }],
      shown: [renamed.uri],
      activeUri: renamed.uri,
    });
  });

  it("changes only the case of a name, and refuses a taken one", async () => {
    await authority.renameEntry(inFolder("notes.txt"), "Notes.txt");
    expect(await fs.readdir(inFolder())).toContain("Notes.txt");
    await fs.writeFile(inFolder("other.txt"), "other\n");
    await expect(authority.renameEntry(inFolder("Notes.txt"), "other.txt")).rejects.toMatchObject({
      code: "already_exists",
    });
    expect(await read("other.txt")).toBe("other\n");
  });
});

describe("deleting", () => {
  it("moves to the trash, closes saved files and keeps unsaved text open", async () => {
    const saved = await authority.openFile(inFolder("src", "deep", "code.ts"));
    const unsavedPath = inFolder("src", "draft.txt");
    await fs.writeFile(unsavedPath, "draft\n");
    const unsaved = await authority.openFile(unsavedPath);
    const typed = type(unsaved.uri, unsaved.rev, "typed ");

    await authority.deleteEntry(inFolder("src"));
    expect(await fs.readFile(path.join(trash, "src", "deep", "code.ts"), "utf8")).toBe("code\n");
    expect(authority.getBufferSnapshot(saved.uri)).toBeUndefined();
    expect(authority.getBufferSnapshot(unsaved.uri)).toMatchObject({
      content: "typed draft\n",
      summary: { dirty: true, rev: typed },
    });
    expect(authority.undo(unsaved.uri).dirty).toBe(true);
    expect(await authority.saveBuffer(unsaved.uri)).toMatchObject({ saved: true });
    expect(await read("src", "draft.txt")).toBe("draft\n");
  });

  it("changes nothing when the trash does not take it or there is none", async () => {
    const opened = await authority.openFile(inFolder("notes.txt"));
    await fs.writeFile(path.join(root, "blocker"), "");
    trash = path.join(root, "blocker");
    await expect(authority.deleteEntry(inFolder("notes.txt"))).rejects.toThrow();
    expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("notes\n");
    await authority.close();
    startAuthority({ moveToTrash: undefined });
    await expect(authority.deleteEntry(inFolder("notes.txt"))).rejects.toMatchObject({
      code: "trash_unavailable",
    });
    expect(await read("notes.txt")).toBe("notes\n");
  });

  it("leaves the folder that is open in the window alone", async () => {
    const folder = await authority.folders.open(inFolder("src"));
    expect(authority.desk.currentArrangement?.folderId).toBe(folder.folderId);
    for (const target of [inFolder("src"), inFolder()]) {
      await expect(authority.deleteEntry(target)).rejects.toMatchObject({ code: "invalid_target" });
      await expect(authority.renameEntry(target, "x")).rejects.toMatchObject({
        code: "invalid_target",
      });
    }
  });
});
