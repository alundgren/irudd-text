import { arrangementAfterMove, type DocumentUri } from "../packages/core/src/index.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  EVEN_SHARE,
  NOTHING_OPEN,
  activate,
  closeSheet,
  goBackTo,
  keepInStash,
  keptTogether,
  moveInStash,
  neighbourOf,
  putAway,
  putInStash,
  restoredFrom,
  setShare,
  sheetAt,
  showIn,
  showInstead,
  type Arrangement,
  type PartOfWindow,
  type Sheet,
} from "../apps/desktop/src/renderer/sheets/arrangement.ts";

const uriOf = (name: string): DocumentUri => `file:///${name}`;
const nameOf = (uri: DocumentUri): string => uri.replace("file:///", "");
const nothing = (): boolean => false;

function sheetOf(arrangement: Arrangement, name: string): Sheet {
  const uri = uriOf(name);
  return sheetAt(arrangement, uri) ?? { uri, view: "text", stashed: false };
}

function look(arrangement: Arrangement, name: string): Arrangement {
  return showInstead(arrangement, sheetOf(arrangement, name), nothing).arrangement;
}

function showAt(arrangement: Arrangement, name: string, at: PartOfWindow): Arrangement {
  return showIn(arrangement, sheetOf(arrangement, name), at, nothing).arrangement;
}

function stashed(...names: readonly string[]): Arrangement {
  return names.reduce(
    (arrangement, name) => putInStash(arrangement, sheetOf(arrangement, name), undefined),
    NOTHING_OPEN,
  );
}

function describeAll({ sheets, shown, activeUri }: Arrangement): string {
  const stash = sheets.filter((sheet) => sheet.stashed).map(({ uri }) => nameOf(uri));
  const window = shown.map((uri) => (uri === activeUri ? `${nameOf(uri)}*` : nameOf(uri)));
  return `${window.join("+")} | ${stash.join(" ")}`;
}

describe("looking at files", () => {
  it("shows every file you look at in the same place, and says which one is gone", () => {
    const first = look(NOTHING_OPEN, "x");
    const second = showInstead(first, sheetOf(first, "y"), nothing);

    expect(describeAll(second.arrangement)).toBe("y* | ");
    expect(second.closed).toEqual([uriOf("x")]);
  });

  it("puts a file from the stash back in its own place when you look at another", () => {
    const { arrangement, closed } = showInstead(
      look(stashed("a", "b", "c"), "b"),
      sheetOf(NOTHING_OPEN, "x"),
      nothing,
    );

    expect(describeAll(arrangement)).toBe("x* | a b c");
    expect(closed).toEqual([]);
  });

  it("puts a file with something unsaved in the stash instead of losing it", () => {
    const unsaved = look(stashed("a"), "x");
    const { arrangement, closed } = showInstead(
      unsaved,
      sheetOf(unsaved, "y"),
      (uri) => uri === uriOf("x"),
    );

    expect(describeAll(arrangement)).toBe("y* | a x");
    expect(closed).toEqual([]);
  });

  it("replaces the one of two you were last in, and leaves the other", () => {
    const pair = activate(showAt(look(stashed("a", "b"), "a"), "b", "right"), uriOf("a"));

    expect(describeAll(look(pair, "x"))).toBe("x*+b | a b");
    expect(look(pair, "x").share).toBe(pair.share);
  });

  it("goes to a file that is already in the window instead of moving it", () => {
    const pair = showAt(look(stashed("a", "b"), "a"), "b", "right");

    expect(describeAll(look(pair, "a"))).toBe("a*+b | a b");
  });
});

describe("filling and sharing the window", () => {
  const ALONE = look(stashed("a", "b", "c"), "a");
  const PAIR = showAt(ALONE, "b", "right");

  it.each<readonly [PartOfWindow, string]>([
    ["left", "c*+a | a b c"],
    ["right", "a+c* | a b c"],
    ["full", "c* | a b c"],
  ])("puts a file on the %s beside the one there", (at, expected) => {
    expect(describeAll(showAt(ALONE, "c", at))).toBe(expected);
  });

  it.each<readonly [PartOfWindow, string]>([
    ["left", "c*+b | a b c"],
    ["right", "a+c* | a b c"],
    ["full", "c* | a b c"],
  ])("never lets a third in: on the %s it takes that one's place", (at, expected) => {
    expect(describeAll(showAt(PAIR, "c", at))).toBe(expected);
  });

  it("lets two change sides, each keeping its width", () => {
    const swapped = showAt(setShare(PAIR, 0.7), "a", "right");

    expect(describeAll(swapped)).toBe("b+a* | a b c");
    expect(swapped.share).toBeCloseTo(0.3);
  });

  it("starts even again when a new pair is made", () => {
    const uneven = setShare(PAIR, 0.7);

    expect(showAt(showAt(uneven, "c", "full"), "a", "left").share).toBe(EVEN_SHARE);
  });
});

describe("putting files in the stash", () => {
  it("keeps a file at the end while it stays in the window, and takes it out again", () => {
    const kept = keepInStash(look(stashed("a", "b"), "x"), uriOf("x"));

    expect(describeAll(kept)).toBe("x* | a b x");
    expect(describeAll(keepInStash(kept, uriOf("x"), false))).toBe("x* | a b");
  });

  it("puts a file away, and leaves the window to the one beside it", () => {
    const pair = showAt(look(stashed("a"), "x"), "y", "right");

    expect(describeAll(putAway(pair, uriOf("y")))).toBe("x* | a y");
    expect(describeAll(putAway(look(stashed("a"), "a"), uriOf("a")))).toBe(" | a");
  });

  it("puts a file down where you let go of it", () => {
    const stash = stashed("a", "b", "c");

    expect(describeAll(putInStash(stash, sheetOf(stash, "c"), uriOf("a")))).toBe(" | c a b");
    expect(describeAll(putInStash(stash, sheetOf(stash, "new"), uriOf("b")))).toBe(" | a new b c");
    expect(putInStash(stash, sheetOf(stash, "b"), uriOf("c"))).toBe(stash);
  });

  it("can change the order without taking a file out of the window", () => {
    const shown = look(stashed("a", "b"), "b");

    expect(describeAll(moveInStash(shown, sheetOf(shown, "b"), uriOf("a")))).toBe("b* | b a");
  });

  it("steps through the stash from the file you are in", () => {
    const stash = stashed("a", "b", "c");

    expect(neighbourOf(stash, uriOf("b"), 1)).toBe(uriOf("c"));
    expect(neighbourOf(stash, uriOf("c"), 1)).toBeUndefined();
    expect(neighbourOf(stash, uriOf("x"), 1)).toBe(uriOf("a"));
    expect(neighbourOf(stash, undefined, -1)).toBe(uriOf("c"));
  });

  it("goes on in the other file when one of two closes", () => {
    const pair = showAt(look(stashed("a", "b"), "a"), "b", "right");

    expect(describeAll(closeSheet(pair, uriOf("b")))).toBe("a* | a");
  });

  it("keeps a newly saved file where its unnamed one lay", () => {
    const shown = look(stashed("a", "unnamed", "c"), "unnamed");
    const move = { from: uriOf("unnamed"), to: uriOf("named") };

    expect(describeAll(arrangementAfterMove(shown, move))).toBe("named* | a named c");
  });
});

describe("going back to an earlier arrangement", () => {
  it("brings back a file that was thrown out, in its place", () => {
    const before = look(stashed("a", "b", "c"), "a");
    const now = closeSheet(before, uriOf("b"));

    const back = goBackTo(before, now, [uriOf("b")], nothing);
    expect(describeAll(back.arrangement)).toBe("a* | a b c");
    expect(describeAll(goBackTo(before, now, [], nothing).arrangement)).toBe("a* | a c");
  });

  it("lets go of a file that came since, unless it has something unsaved", () => {
    const before = look(stashed("a"), "a");
    const now = putInStash(before, sheetOf(before, "new"), undefined);

    expect(goBackTo(before, now, [], nothing).closed).toEqual([uriOf("new")]);
    expect(describeAll(goBackTo(before, now, [], () => true).arrangement)).toBe("a* | a new");
  });
});

describe("opening what was saved", () => {
  it("drops what cannot be opened, and finds a place for a new file without a name", () => {
    const saved = showAt(look(stashed("a", "b"), "a"), "gone", "right");
    const restored = restoredFrom(saved, (uri) => uri !== uriOf("gone"), ["untitled:1"]);

    expect(describeAll(restored)).toBe("a* | a b untitled:1");
  });
});

describe("files an agent laid out", () => {
  it("join the stash when you keep them, and your own passing file is let go", () => {
    const own = look(stashed("a", "b"), "x");
    const scene = look(stashed("b", "s"), "s");
    const { arrangement, closed } = keptTogether(own, scene, nothing);

    expect(describeAll(arrangement)).toBe("s* | a b s");
    expect(closed).toEqual([uriOf("x")]);
  });
});
