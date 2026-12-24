import type { DocumentUri } from "../packages/core/src/index.ts";
import { describe, expect, it } from "vite-plus/test";
import { dropZones, targetAt } from "../apps/desktop/src/renderer/strip/drop-zones.ts";
import { Pinch } from "../apps/desktop/src/renderer/strip/pinch.ts";
import {
  EMPTY_STRIP,
  addSheet,
  arrange,
  arrangedLike,
  closeSheet,
  pickSheets,
  placesOf,
  setShare,
  sheetAt,
  showLoose,
  stepSheet,
  type DropTarget,
  type Side,
  type StripState,
} from "../apps/desktop/src/renderer/strip/strip-model.ts";

const uriOf = (name: string): DocumentUri => `file:///${name}`;
const nameOf = (uri: DocumentUri): string => uri.replace("file:///", "");

const beside = (name: string, side: Side): DropTarget => ({
  kind: "beside",
  uri: uriOf(name),
  side,
});
const between = (index: number): DropTarget => ({ kind: "between", index });

function stripOf(...names: readonly string[]): StripState {
  return names.reduce((strip, name) => addSheet(strip, uriOf(name), "text"), EMPTY_STRIP);
}

function drop(strip: StripState, name: string, target: DropTarget): StripState {
  const uri = uriOf(name);
  return arrange(strip, sheetAt(strip, uri) ?? { uri, view: "text", loose: false }, target);
}

function describePlaces(strip: StripState): string {
  return placesOf(strip.sheets)
    .map((place) => place.map(({ uri }) => nameOf(uri)).join("+"))
    .join(" ");
}

const FOUR = stripOf("a", "b", "c", "d");
const WITH_PAIR = drop(FOUR, "d", beside("b", "right"));

describe("putting a file down on the strip", () => {
  it.each([
    ["the right half of another", "d", beside("b", "right"), "a b+d c"],
    ["the left half of another", "a", beside("c", "left"), "b a+c d"],
    ["another, coming from the file list", "new", beside("a", "left"), "new+a b c d"],
    ["the room between two", "a", between(3), "b c a d"],
    ["the start", "d", between(0), "d a b c"],
    ["the end, coming from the file list", "new", between(4), "a b c d new"],
  ])("puts it on %s", (_where, name, target, expected) => {
    expect(describePlaces(drop(FOUR, name, target))).toBe(expected);
  });

  it.each([
    ["back on its own", between(3), "a b c d"],
    ["before the one it shared with", between(1), "a d b c"],
    ["over to another", beside("a", "right"), "a+d b c"],
  ])("takes one of two that share %s", (_where, target, expected) => {
    expect(describePlaces(drop(WITH_PAIR, "d", target))).toBe(expected);
  });

  it("never lets a third file in", () => {
    expect(drop(WITH_PAIR, "c", beside("b", "left"))).toBe(WITH_PAIR);
    expect(drop(WITH_PAIR, "new", beside("d", "right"))).toBe(WITH_PAIR);
  });

  it("lets two that share change sides, each keeping its width", () => {
    const uneven = setShare(WITH_PAIR, uriOf("b"), 0.7);
    const swapped = drop(uneven, "d", beside("b", "left"));

    expect(describePlaces(swapped)).toBe("a d+b c");
    expect(sheetAt(swapped, uriOf("d"))?.shareWithNext).toBeCloseTo(0.3);
    expect(drop(uneven, "d", beside("b", "right"))).toBe(uneven);
  });

  it("changes nothing when it goes back where it was", () => {
    expect(drop(FOUR, "b", { kind: "home" })).toBe(FOUR);
    expect(drop(FOUR, "b", between(1))).toBe(FOUR);
    expect(drop(FOUR, "b", between(2))).toBe(FOUR);
  });

  it("steps through every place with the menu, out of a pair and past the others", () => {
    const steps = [WITH_PAIR];
    for (let count = 0; count < 4; count++) {
      steps.push(stepSheet(steps.at(-1)!, uriOf("b"), 1));
    }

    expect(steps.map(describePlaces)).toEqual([
      "a b+d c",
      "a d+b c",
      "a d b c",
      "a d c b",
      "a d c b",
    ]);
  });
});

describe("two files that share the window", () => {
  it("part when one closes, and you go on in the other", () => {
    const strip = closeSheet({ ...WITH_PAIR, activeUri: uriOf("b") }, uriOf("b"));

    expect(describePlaces(strip)).toBe("a d c");
    expect(strip.activeUri).toBe(uriOf("d"));
  });

  it("are not split by a file you open from one of them", () => {
    const { strip } = showLoose({ ...WITH_PAIR, activeUri: uriOf("b") }, uriOf("x"), "text");

    expect(describePlaces(strip)).toBe("a b+d x c");
  });

  it("do not take in the next file when one of them is gone", () => {
    const left = pickSheets(WITH_PAIR.sheets, ({ uri }) => uri !== uriOf("d"));

    expect(describePlaces({ ...WITH_PAIR, sheets: left })).toBe("a b c");
  });
});

describe("going back to an earlier arrangement", () => {
  it("puts the files back as they stood, and leaves later ones at the end", () => {
    const now = addSheet(WITH_PAIR, uriOf("later"), "text");

    expect(describePlaces(arrangedLike(now, FOUR))).toBe("a b c d later");
  });

  it("does not bring back a file that has closed since", () => {
    const now = closeSheet(FOUR, uriOf("b"));

    expect(describePlaces(arrangedLike(now, WITH_PAIR))).toBe("a d c");
  });
});

describe("what a file in hand is over", () => {
  const SPOTS = [0, 230, 460, 690].map((left) => ({ left, width: 200 }));

  function describeTarget(
    strip: StripState,
    held: string,
    x: number,
    current?: DropTarget,
  ): string {
    const target = targetAt(dropZones(placesOf(strip.sheets), SPOTS, uriOf(held)), x, current);
    if (target?.kind === "between") {
      return `between ${target.index}`;
    }
    return target?.kind === "beside"
      ? `${target.side} of ${nameOf(target.uri)}`
      : (target?.kind ?? "nothing");
  }

  it("is always somewhere, wherever you point", () => {
    const points = [-50, 10, 60, 150, 190, 215, 300, 440, 475, 520, 600, 9_999];

    expect(points.map((x) => describeTarget(FOUR, "b", x))).toEqual([
      "between 0",
      "between 0",
      "left of a",
      "right of a",
      "home",
      "home",
      "home",
      "home",
      "home",
      "left of c",
      "right of c",
      "between 4",
    ]);
  });

  it("is beside two that share, never in them", () => {
    expect([240, 300, 400].map((x) => describeTarget(WITH_PAIR, "a", x))).toEqual([
      "home",
      "home",
      "between 2",
    ]);
  });

  it("is the other's place when you move one of two past the other", () => {
    expect([240, 270, 320, 400, 425].map((x) => describeTarget(WITH_PAIR, "d", x))).toEqual([
      "between 1",
      "left of b",
      "home",
      "home",
      "between 2",
    ]);
  });

  it("does not flicker between two answers when the hand shakes", () => {
    expect(describeTarget(FOUR, "d", 95, beside("a", "right"))).toBe("right of a");
    expect(describeTarget(FOUR, "d", 80, beside("a", "right"))).toBe("left of a");
  });
});

describe("pinching", () => {
  function turnEvery(ms: number, ...distances: readonly number[]): readonly (string | undefined)[] {
    const pinch = new Pinch();
    return distances
      .map((distance, index) => pinch.turn(distance, 1_000 + index * ms))
      .filter((direction) => direction !== undefined);
  }

  it("switches once for one pinch, however long it is", () => {
    expect(turnEvery(16, ...Array.from({ length: 40 }, () => 6))).toEqual(["out"]);
    expect(turnEvery(16, ...Array.from({ length: 40 }, () => -6))).toEqual(["in"]);
  });

  it("switches at one step of a mouse wheel, and not at a touch", () => {
    expect(turnEvery(500, 120, -120)).toEqual(["out", "in"]);
    expect(turnEvery(500, 3, 3, 3, 3)).toEqual([]);
  });
});
