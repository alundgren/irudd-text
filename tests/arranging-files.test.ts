import { arrangementAfterMove, type DocumentUri } from "../packages/core/src/index.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  EVEN_SHARE,
  NOTHING_OPEN,
  activate,
  closeSheet,
  goBackTo,
  keptTogether,
  moveInStash,
  isFull,
  neighbourOf,
  partOf,
  putAway,
  putInStash,
  restoredFrom,
  setShare,
  sheetAt,
  showIn,
  showInstead,
  stashOf,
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

function describeAll(arrangement: Arrangement): string {
  const { shown, activeUri } = arrangement;
  const stash = stashOf(arrangement).map(nameOf);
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

    expect(describeAll(look(pair, "x"))).toBe("x*+b | a");
    expect(look(pair, "x").share).toBe(pair.share);
  });

  it("goes to a file that is already in the window instead of moving it", () => {
    const pair = showAt(look(stashed("a", "b"), "a"), "b", "right");

    expect(describeAll(look(pair, "a"))).toBe("a*+b | ");
  });
});

describe("filling and sharing the window", () => {
  const ALONE = look(stashed("a", "b", "c"), "a");
  const PAIR = showAt(ALONE, "b", "right");

  it.each<readonly [PartOfWindow, string]>([
    ["left", "c*+a | b"],
    ["right", "a+c* | b"],
    ["full", "c* | a b"],
  ])("puts a file on the %s beside the one there", (at, expected) => {
    expect(describeAll(showAt(ALONE, "c", at))).toBe(expected);
  });

  it.each<readonly [PartOfWindow, string]>([
    ["left", "c*+b | a"],
    ["right", "a+c* | b"],
    ["full", "c* | a b"],
  ])("never lets a third in: on the %s it takes that one's place", (at, expected) => {
    expect(describeAll(showAt(PAIR, "c", at))).toBe(expected);
  });

  it("keeps a file on the side you put it until the other side has one too", () => {
    const waiting = showAt(stashed("a", "b", "c"), "a", "left");
    expect(partOf(waiting, uriOf("a"))).toBe("left");
    expect(isFull(waiting)).toBe(false);

    const both = showAt(waiting, "b", "right");
    expect(describeAll(both)).toBe("a+b* | c");
    expect(isFull(both)).toBe(true);

    const replaced = showAt(waiting, "b", "left");
    expect(describeAll(replaced)).toBe("b* | a c");
    expect(partOf(replaced, uriOf("b"))).toBe("left");
    expect(isFull(showAt(waiting, "a", "full"))).toBe(true);
  });

  it("leaves one of two on its side when the other goes back to the stash", () => {
    const left = putInStash(PAIR, sheetOf(PAIR, "a"), undefined);

    expect(partOf(left, uriOf("b"))).toBe("right");
  });

  it("lets two change sides, each keeping its width", () => {
    const swapped = showAt(setShare(PAIR, 0.7), "a", "right");

    expect(describeAll(swapped)).toBe("b+a* | c");
    expect(swapped.share).toBeCloseTo(0.3);
  });

  it("starts even again when a new pair is made", () => {
    const uneven = setShare(PAIR, 0.7);

    expect(showAt(showAt(uneven, "c", "full"), "a", "left").share).toBe(EVEN_SHARE);
  });
});

describe("putting files in the stash", () => {
  it("holds a file in the window or in the stash, never in both", () => {
    const down = look(stashed("a", "b", "c"), "b");

    expect(describeAll(down)).toBe("b* | a c");
    expect(describeAll(putAway(down, uriOf("b")))).toBe(" | a b c");
    expect(describeAll(closeSheet(down, uriOf("b")))).toBe(" | a c");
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

  it("can be put in another order", () => {
    const stash = stashed("a", "b");

    expect(describeAll(moveInStash(stash, sheetOf(stash, "b"), uriOf("a")))).toBe(" | b a");
  });

  it("steps through the stash from the file you are in", () => {
    const stash = stashed("a", "b", "c");

    expect(neighbourOf(stash, uriOf("b"), 1)).toBe(uriOf("c"));
    expect(neighbourOf(stash, uriOf("c"), 1)).toBeUndefined();
    expect(neighbourOf(stash, uriOf("x"), 1)).toBe(uriOf("a"));
    expect(neighbourOf(stash, undefined, -1)).toBe(uriOf("c"));
    const pair = showAt(look(stash, "a"), "b", "right");
    expect(neighbourOf(pair, uriOf("a"), 1)).toBe(uriOf("c"));
  });

  it("goes on in the other file when one of two closes", () => {
    const pair = showAt(look(stashed("a", "b"), "a"), "b", "right");

    expect(describeAll(closeSheet(pair, uriOf("b")))).toBe("a* | ");
  });

  it("keeps a newly saved file where its unnamed one lay", () => {
    const shown = look(stashed("a", "unnamed", "c"), "unnamed");
    const move = { from: uriOf("unnamed"), to: uriOf("named") };

    const saved = arrangementAfterMove(shown, move);
    expect(describeAll(saved)).toBe("named* | a c");
    expect(describeAll(putAway(saved, uriOf("named")))).toBe(" | a named c");
  });
});

describe("going back to an earlier arrangement", () => {
  it("brings back a file that was thrown out, in its place", () => {
    const before = look(stashed("a", "b", "c"), "a");
    const now = closeSheet(before, uriOf("b"));

    const back = goBackTo(before, now, [uriOf("b")], nothing);
    expect(describeAll(back.arrangement)).toBe("a* | b c");
    expect(describeAll(goBackTo(before, now, [], nothing).arrangement)).toBe("a* | c");
  });

  it("lets go of a file that came since, unless it has something unsaved", () => {
    const before = look(stashed("a"), "a");
    const now = putInStash(before, sheetOf(before, "new"), undefined);

    expect(goBackTo(before, now, [], nothing).closed).toEqual([uriOf("new")]);
    expect(describeAll(goBackTo(before, now, [], () => true).arrangement)).toBe("a* | new");
  });
});

describe("opening what was saved", () => {
  it("drops what cannot be opened, and finds a place for a new file without a name", () => {
    const saved = showAt(look(stashed("a", "b"), "a"), "gone", "right");
    const restored = restoredFrom(saved, (uri) => uri !== uriOf("gone"), ["untitled:1"]);

    expect(describeAll(restored)).toBe("a* | b untitled:1");
  });
});

describe("files an agent laid out", () => {
  it("join the stash when you keep them, and your own passing file is let go", () => {
    const own = look(stashed("a", "b"), "x");
    const scene = look(stashed("b", "s"), "s");
    const { arrangement, closed } = keptTogether(own, scene, nothing);

    expect(describeAll(arrangement)).toBe("s* | a b");
    expect(closed).toEqual([uriOf("x")]);
  });
});
