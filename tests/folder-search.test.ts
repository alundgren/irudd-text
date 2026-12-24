import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { HUMAN_ACTOR_ID, type DocumentUri } from "@irudd-text/core";
import { AuthorityService, filePathToDocumentUri } from "@irudd-text/authority";

let root: string;
let folder: string;
let authority: AuthorityService;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-search-")));
  folder = path.join(root, "my folder");
  await fs.mkdir(folder);
  authority = new AuthorityService({
    stateDir: path.join(root, "state"),
    enableDiskWatcher: false,
  });
});

afterEach(async () => {
  await authority.close();
  await fs.rm(root, { recursive: true, force: true });
});

async function writeFiles(files: Readonly<Record<string, string | Buffer>>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    if (typeof content === "string") {
      await fs.writeFile(path.join(folder, name), content, "utf8");
    } else {
      await fs.writeFile(path.join(folder, name), content);
    }
  }
}

function uriOf(name: string): DocumentUri {
  return filePathToDocumentUri(path.join(folder, name));
}

async function openAndInsert(name: string, insert: string): Promise<void> {
  const { uri, rev } = await authority.openFile(path.join(folder, name));
  authority.applyRawChanges({
    uri,
    actorId: HUMAN_ACTOR_ID,
    baseRev: rev,
    changes: [{ from: 0, to: 0, insert }],
  });
}

describe("searching a folder without git filtering", () => {
  it("finds matches across all text files including dotfiles and files named in .gitignore, while skipping binary files", async () => {
    await writeFiles({
      ".gitignore": "not-ignored-here.txt\n",
      "not-ignored-here.txt": "needle\n",
      ".config/settings.txt": "needle\n",
      "src/åäö file.txt": "first\r\n😀 å Needle here\r\n",
      "binary.dat": Buffer.from([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x00, 0x01]),
    });

    const expected = {
      matches: [
        { uri: uriOf(".config/settings.txt"), line: 1, column: 1, text: "needle" },
        { uri: uriOf("not-ignored-here.txt"), line: 1, column: 1, text: "needle" },
        { uri: uriOf("src/åäö file.txt"), line: 2, column: 6, text: "😀 å Needle here" },
      ],
      truncated: false,
    };

    expect(await authority.searchFolder({ path: folder, query: "needle" })).toEqual(expected);
    expect(
      await authority.searchFolder({ path: folder, query: "needle" }, { disableRipgrep: true }),
    ).toEqual(expected);
  });

  it("searches unsaved text in memory instead of the file on disk", async () => {
    await writeFiles({
      "edited.txt": "on disk\n",
      "other.txt": "on disk\n",
    });
    await openAndInsert("edited.txt", "typed\nnot ");

    expect((await authority.searchFolder({ path: folder, query: "typed" })).matches).toEqual([
      { uri: uriOf("edited.txt"), line: 1, column: 1, text: "typed" },
    ]);
    expect((await authority.searchFolder({ path: folder, query: "on disk" })).matches).toEqual([
      { uri: uriOf("edited.txt"), line: 2, column: 5, text: "not on disk" },
      { uri: uriOf("other.txt"), line: 1, column: 1, text: "on disk" },
    ]);
    expect(
      (await authority.searchFolder({ path: folder, query: "on disk" }, { disableRipgrep: true }))
        .matches,
    ).toEqual([
      { uri: uriOf("edited.txt"), line: 2, column: 5, text: "not on disk" },
      { uri: uriOf("other.txt"), line: 1, column: 1, text: "on disk" },
    ]);
  });

  it("finds unsaved text of a file that is gone from disk", async () => {
    await writeFiles({ "gone.txt": "x\n" });
    await openAndInsert("gone.txt", "typed ");
    await fs.rm(path.join(folder, "gone.txt"));
    expect((await authority.searchFolder({ path: folder, query: "typed" })).matches).toEqual([
      { uri: uriOf("gone.txt"), line: 1, column: 1, text: "typed x" },
    ]);
  });

  it("does not show the temporary file of a save in progress", async () => {
    await writeFiles({ "a.txt": "needle\n", ".irudd-tmp-1-abc": "needle\n" });
    expect((await authority.searchFolder({ path: folder, query: "needle" })).matches).toEqual([
      { uri: uriOf("a.txt"), line: 1, column: 1, text: "needle" },
    ]);
    expect(
      (await authority.searchFolder({ path: folder, query: "needle" }, { disableRipgrep: true }))
        .matches,
    ).toEqual([{ uri: uriOf("a.txt"), line: 1, column: 1, text: "needle" }]);
  });

  it("ends lines in the same place for Windows and Unix files", async () => {
    await writeFiles({ "unix.txt": "hello\n", "windows.txt": "hello\r\n" });
    const search = async (query: string, disableRipgrep = false) =>
      (
        await authority.searchFolder({ path: folder, query, regex: true }, { disableRipgrep })
      ).matches.map(({ uri, column }) => ({ uri, column }));
    expect(await search("hello$")).toEqual([
      { uri: uriOf("unix.txt"), column: 1 },
      { uri: uriOf("windows.txt"), column: 1 },
    ]);
    expect(await search("hello$", true)).toEqual([
      { uri: uriOf("unix.txt"), column: 1 },
      { uri: uriOf("windows.txt"), column: 1 },
    ]);
    expect(await search("o.$")).toEqual([]);
    expect(await search("o.$", true)).toEqual([]);
  });

  it("treats the query as plain text unless asked for a regular expression", async () => {
    await writeFiles({ "a.txt": "a.c\nabc\nABC\n--files\n" });
    const linesFound = async (options: {
      readonly query: string;
      readonly regex?: boolean;
      readonly caseSensitive?: boolean;
      readonly disableRipgrep?: boolean;
    }): Promise<readonly number[]> =>
      (
        await authority.searchFolder(
          {
            path: folder,
            query: options.query,
            regex: options.regex,
            caseSensitive: options.caseSensitive,
          },
          { disableRipgrep: options.disableRipgrep },
        )
      ).matches.map(({ line }) => line);

    for (const disableRipgrep of [false, true]) {
      expect(await linesFound({ query: "a.c", disableRipgrep })).toEqual([1]);
      expect(await linesFound({ query: "a.c", regex: true, disableRipgrep })).toEqual([1, 2, 3]);
      expect(
        await linesFound({ query: "a.c", regex: true, caseSensitive: true, disableRipgrep }),
      ).toEqual([1, 2]);
      expect(await linesFound({ query: "--files", disableRipgrep })).toEqual([4]);
      expect(await linesFound({ query: "nowhere", disableRipgrep })).toEqual([]);
    }
  });

  it("finds text next to unusual line separators", async () => {
    await writeFiles({ "odd.txt": "a\u2028needle\u2029b\u0085c\n" });
    const expected = [
      { uri: uriOf("odd.txt"), line: 1, column: 3, text: "a\u2028needle\u2029b\u0085c" },
    ];
    expect((await authority.searchFolder({ path: folder, query: "needle" })).matches).toEqual(
      expected,
    );
    expect(
      (await authority.searchFolder({ path: folder, query: "needle" }, { disableRipgrep: true }))
        .matches,
    ).toEqual(expected);
  });

  it("stops at the limit and shortens very long lines around the match", async () => {
    await writeFiles({
      "long.txt": `${"x".repeat(1_000_000)}needle${"y".repeat(1_000_000)}\n`,
      "many.txt": "hit\n".repeat(20_000),
    });
    const many = await authority.searchFolder({ path: folder, query: "hit", limit: 10 });
    expect(many.matches.length).toBe(10);
    expect(many.truncated).toBe(true);

    const [long] = (await authority.searchFolder({ path: folder, query: "needle" })).matches;
    expect(long?.column).toBe(1_000_001);
    expect(long?.text).toContain("xneedley");
    expect(long?.text.length).toBe(400);
  });

  it("says what is wrong with a search it cannot run", async () => {
    await expect(
      authority.searchFolder({ path: folder, query: "(", regex: true }),
    ).rejects.toMatchObject({ code: "invalid_search" });
    for (const query of ["", "a\nb", "a\0b"]) {
      await expect(authority.searchFolder({ path: folder, query })).rejects.toMatchObject({
        code: "invalid_search",
      });
    }
    await expect(
      authority.searchFolder({ path: path.join(root, "missing"), query: "x" }),
    ).rejects.toMatchObject({ code: "file_not_found" });
  });
});
