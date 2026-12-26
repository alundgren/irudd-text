import { describe, expect, it } from "vite-plus/test";
import { RopeText } from "@irudd-text/core";
import { findByName } from "../apps/desktop/src/renderer/find/find-by-name.ts";
import { findInText, indexAfter } from "../apps/desktop/src/renderer/find/find-in-text.ts";

const PATHS = [
  "docs/desk-notes.md",
  "src/app/desk-window.ts",
  "src/app/DeskDrawer.tsx",
  "src/window/open.ts",
  "README.md",
];

function namesFor(wanted: string, limit = 10): readonly string[] {
  return findByName(PATHS, wanted, limit).map((found) => found.path);
}

describe("finding a file by name", () => {
  it("puts the file whose name starts with the letters first", () => {
    expect(namesFor("desk-w")[0]).toBe("src/app/desk-window.ts");
    expect(namesFor("readme")).toEqual(["README.md"]);
  });

  it("finds words by their first letters", () => {
    expect(namesFor("dd")[0]).toBe("src/app/DeskDrawer.tsx");
  });

  it("takes folders, backslashes and spaces as they come", () => {
    expect(namesFor("window\\open")[0]).toBe("src/window/open.ts");
    expect(namesFor("desk window")[0]).toBe("src/app/desk-window.ts");
  });

  it("points at the letters it matched", () => {
    const [found] = findByName(PATHS, "open", 1);
    expect(found?.letters.map((index) => found.path[index]).join("")).toBe("open");
  });

  it("lists the first files when nothing is typed, and none that lack a letter", () => {
    expect(namesFor("", 2)).toEqual(PATHS.slice(0, 2));
    expect(namesFor("zzz")).toEqual([]);
  });

  it("treats capitals after digits or non-ASCII lowercase as word starts", () => {
    const ranked = findByName(["docs/abc.ts", "v2Client.ts"], "c", 10).map((found) => found.path);
    expect(ranked[0]).toBe("v2Client.ts");

    const accented = findByName(["docs/an.ts", "éName.ts"], "n", 10).map((found) => found.path);
    expect(accented[0]).toBe("éName.ts");
  });
});

describe("finding text in a file", () => {
  const text = RopeText.of("Desk desk\nnothing\ndesk");

  it("ignores case until a capital letter is typed", () => {
    expect(findInText(text, "desk").map((span) => span.from)).toEqual([0, 5, 18]);
    expect(findInText(text, "Desk").map((span) => span.from)).toEqual([0]);
  });

  it("finds nothing for an empty search and does not overlap", () => {
    expect(findInText(text, "")).toEqual([]);
    expect(findInText(RopeText.of("aaaa"), "aa")).toHaveLength(2);
  });

  it("goes on from the cursor and starts over at the end", () => {
    const spans = findInText(text, "desk");
    expect(indexAfter(spans, 4)).toBe(1);
    expect(indexAfter(spans, 20)).toBe(0);
  });

  it("keeps places right on lines where lower case is longer", () => {
    const [found] = findInText(RopeText.of("İİ desk"), "desk");
    expect(found?.from).toBe(3);
  });
});
