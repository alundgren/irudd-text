import type { DocumentUri } from "../packages/core/src/index.ts";
import { describe, expect, it } from "vite-plus/test";
import { SLIDING, springTowards, type Moving } from "../apps/desktop/src/renderer/sheets/motion.ts";
import {
  cardBoxAt,
  cardIndexAt,
  furthestScroll,
  layOutStash,
  scrollToSee,
  visibleStashRange,
} from "../apps/desktop/src/renderer/sheets/stash-layout.ts";
import { foundInStash, searchFor } from "../apps/desktop/src/renderer/sheets/stash-search.ts";
import {
  PAIR_GAP,
  SIDE_ROOM,
  slotsIn,
  withNotes,
  type Slot,
} from "../apps/desktop/src/renderer/sheets/window-layout.ts";

const uriOf = (name: string): DocumentUri => `file:///${name}`;
const WINDOW = 1_000;
const ROOM = WINDOW - 2 * SIDE_ROOM;

function slotsOf(names: readonly string[], share = 0.5, answered?: string): readonly Slot[] {
  const shown = names.map(uriOf);
  const slots = slotsIn(WINDOW, { shown, share }, (uri) => uri === uriOf(answered ?? ""));
  return shown.map((uri) => slots.get(uri)!);
}

describe("the files in the window", () => {
  it("is one that fills it", () => {
    expect(slotsOf(["a"])).toEqual([
      { left: SIDE_ROOM, size: { whole: ROOM, paper: ROOM, notes: 0 } },
    ]);
  });

  it.each([0.5, 0.3, 0.9, 0, 1])("is two that fill it, however they share it (%s)", (share) => {
    const [left, right] = slotsOf(["a", "b"], share);

    expect(left!.size.whole + PAIR_GAP + right!.size.whole).toBe(ROOM);
    expect(right!.left + right!.size.whole).toBe(WINDOW - SIDE_ROOM);
    expect(Math.min(left!.size.whole, right!.size.whole)).toBeGreaterThanOrEqual(260);
  });

  it("leaves the other one where it is when one gets answers", () => {
    const before = slotsOf(["a", "b"]);
    const [left, right] = slotsOf(["a", "b"], 0.5, "b");

    expect(left).toEqual(before[0]);
    expect(right!.size.whole).toBe(before[1]!.size.whole);
    expect(right!.size.notes).toBeGreaterThan(0);
  });

  it("lays answers over the text of a narrow one rather than squeezing it away", () => {
    expect(withNotes(900, true)).toEqual({ whole: 900, paper: 560, notes: 340 });
    expect(withNotes(300, true)).toEqual({ whole: 300, paper: 300, notes: 220 });
  });
});

describe("the stash", () => {
  const SIZE = { width: 1_200, height: 860 };

  it.each([0, 1, 4, 9, 40])(
    "keeps %s files apart, inside the window and above the bar",
    (count) => {
      const layout = layOutStash(count, SIZE);
      const boxes = Array.from({ length: count }, (_, index) => cardBoxAt(layout, index));

      for (const { left, width } of boxes) {
        expect(left).toBeGreaterThanOrEqual(0);
        expect(left + width).toBeLessThanOrEqual(SIZE.width);
      }
      expect(layout.grid.top + layout.grid.height).toBeLessThan(layout.bar.top);
      expect(new Set(boxes.map(({ left, top }) => `${left} ${top}`)).size).toBe(count);
    },
  );

  it("shows few files large, and scrolls only when many no longer fit", () => {
    const [few, some, many] = [3, 9, 40].map((count) => layOutStash(count, SIZE));

    expect(few!.card.width).toBeGreaterThan(some!.card.width);
    expect(furthestScroll(some!)).toBe(0);
    expect(furthestScroll(many!)).toBeGreaterThan(0);
  });

  it("finds the place under your hand, and the last one past the end", () => {
    const layout = layOutStash(9, SIZE);
    const indexes = Array.from({ length: 9 }, (_, index) => index);
    const middles = indexes.map((index) => cardBoxAt(layout, index));

    expect(
      middles.map(({ left, top, width, height }) =>
        cardIndexAt(layout, left + width / 2, top + height / 2, 8),
      ),
    ).toEqual(indexes);
    expect(cardIndexAt(layout, SIZE.width, layout.bar.top, 8)).toBe(8);
  });

  it("scrolls no further than needed to see a file", () => {
    const layout = layOutStash(40, SIZE);

    expect(scrollToSee(layout, 0, 0)).toBe(0);
    expect(scrollToSee(layout, 39, 0)).toBeCloseTo(furthestScroll(layout));
    expect(scrollToSee(layout, 0, 500)).toBe(0);
  });

  it("slices only the visible rows and a one-row buffer when the stash scrolls", () => {
    const empty = layOutStash(0, SIZE);
    expect(visibleStashRange(empty, 0, 0, 0)).toEqual({ start: 0, end: 0 });

    const few = layOutStash(4, SIZE);
    expect(visibleStashRange(few, 0, 0, 4)).toEqual({ start: 0, end: 4 });

    const many = layOutStash(60, SIZE);
    const top = visibleStashRange(many, 0, 0, 60);
    expect(top.start).toBe(0);
    expect(top.end).toBeLessThan(60);

    const maxScroll = furthestScroll(many);
    const bottom = visibleStashRange(many, maxScroll, maxScroll, 60);
    expect(bottom.start).toBeGreaterThan(0);
    expect(bottom.end).toBe(60);
  });

  it("has three equal places beside each other along the bottom", () => {
    const { parts, bar } = layOutStash(4, SIZE);
    const { left, full, right } = parts;

    expect(new Set([left, full, right].map(({ width }) => width)).size).toBe(1);
    expect(left.left + left.width).toBeLessThan(full.left);
    expect(full.left + full.width / 2).toBeCloseTo(SIZE.width / 2);
    expect(right.left + right.width).toBeLessThan(SIZE.width);
    expect(full.top).toBeGreaterThan(bar.top);
    expect(full.top + full.height).toBeLessThan(SIZE.height);
  });
});

describe("finding a file in the stash", () => {
  const STASH = ["src/app/menu.ts", "docs/menu.md", "src/menu/index.ts"].map(uriOf);
  const pathOf = (uri: DocumentUri): string => uri.replace("file:///", "");
  const nameOf = (uri: DocumentUri): string => pathOf(uri).split("/").at(-1) ?? "";
  const found = (words: string): readonly string[] =>
    foundInStash(STASH, words, pathOf).map(pathOf);

  it("takes every word, in any order, from the name or the folder", () => {
    expect(found("ts MENU")).toEqual(["src/app/menu.ts", "src/menu/index.ts"]);
    expect(found("  ")).toHaveLength(3);
    expect(found("nowhere")).toEqual([]);
  });

  it("picks a file with that name before one whose folder has it", () => {
    const reversed = STASH.toReversed();

    expect(searchFor(reversed, "menu", pathOf, nameOf).pickedUri).toBe(uriOf("docs/menu.md"));
    expect(searchFor(reversed, "", pathOf, nameOf).pickedUri).toBeUndefined();
  });
});

describe("things that move", () => {
  function secondsUntilStill(step: (seconds: number) => boolean): number {
    for (let frame = 1; frame < 600; frame++) {
      if (!step(1 / 60)) {
        return frame / 60;
      }
    }
    return Infinity;
  }

  it("lets a dropped sheet swing a little past its place and settle within a second", () => {
    const moving: Moving = { value: 300, speed: 0 };
    let furthestPast = 0;

    const seconds = secondsUntilStill((frame) => {
      const isMoving = springTowards(moving, 0, SLIDING, frame);
      furthestPast = Math.min(furthestPast, moving.value);
      return isMoving;
    });

    expect(moving.value).toBe(0);
    expect(furthestPast).toBeLessThan(-1);
    expect(furthestPast).toBeGreaterThan(-60);
    expect(seconds).toBeLessThan(1);
  });
});
