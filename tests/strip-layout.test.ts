import type { DocumentUri } from "../packages/core/src/index.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  EMPTY_STRIP,
  activate,
  addSheet,
  closeSheet,
  keep,
  replaceSheet,
  setWidth,
  sheetAt,
  showLoose,
  stepSheet,
  type StripState,
} from "../apps/desktop/src/renderer/strip/strip-model.ts";
import { SidewaysWheel } from "../apps/desktop/src/renderer/strip/sideways-wheel.ts";
import {
  PAIR_GAP,
  SHEET_GAP,
  SIDE_ROOM,
  columnsToFit,
  sizeAlone,
  sizesOfPair,
  type SheetContent,
} from "../apps/desktop/src/renderer/strip/strip-layout.ts";
import {
  placeStrip,
  restNear,
  shiftToShow,
  whereStripRests,
  type PlacedStrip,
} from "../apps/desktop/src/renderer/strip/strip-rest.ts";
import {
  glideWithin,
  springTowards,
  SLIDING,
  type Moving,
} from "../apps/desktop/src/renderer/strip/motion.ts";

const uriOf = (name: string): DocumentUri => `file:///${name}`;

function show(strip: StripState, name: string): StripState {
  return showLoose(strip, uriOf(name), "text").strip;
}

function describeStrip(strip: StripState): string {
  return strip.sheets
    .map((sheet) => {
      const name = sheet.uri.replace("file:///", "");
      const shown = sheet.loose ? `(${name})` : name;
      return sheet.uri === strip.activeUri ? `${shown}*` : shown;
    })
    .join(" ");
}

function stripOf(...names: string[]): StripState {
  return names.reduce((strip, name) => keep(show(strip, name), uriOf(name)), EMPTY_STRIP);
}

describe("the sheets on the strip", () => {
  it("shows every file you look at on the same loose sheet", () => {
    const strip = ["x", "y", "z"].reduce(show, activate(stripOf("a", "b"), uriOf("a")));

    expect(describeStrip(strip)).toBe("a (z)* b");
  });

  it("says which file left the loose sheet, so it can be let go", () => {
    const first = showLoose(stripOf("a"), uriOf("x"), "text");
    const second = showLoose(first.strip, uriOf("y"), "text");

    expect(first.replacedUri).toBeUndefined();
    expect(second.replacedUri).toBe(uriOf("x"));
  });

  it("moves the loose sheet next to the sheet you went to", () => {
    const looking = show(activate(stripOf("a", "b", "c"), uriOf("a")), "x");
    const strip = show(activate(looking, uriOf("c")), "y");

    expect(describeStrip(strip)).toBe("a b c (y)*");
  });

  it("goes to a file that is already there instead of showing it twice", () => {
    const strip = show(show(stripOf("a", "b"), "x"), "a");

    expect(describeStrip(strip)).toBe("a* b (x)");
  });

  it("adds a new file without taking the loose sheet's place", () => {
    const looking = show(activate(stripOf("a", "b"), uriOf("a")), "x");

    expect(describeStrip(addSheet(looking, uriOf("new"), "text"))).toBe("a (x) new* b");
  });

  it("keeps the loose sheet, and its width, once you set how wide it is", () => {
    const widened = setWidth(show(stripOf("a"), "x"), uriOf("x"), 1_400);
    const strip = show(widened, "y");

    expect(describeStrip(strip)).toBe("a x (y)*");
    expect(sheetAt(strip, uriOf("x"))?.width).toBe(1_400);
    expect(sheetAt(strip, uriOf("y"))?.width).toBeUndefined();
  });

  it("keeps the loose sheet when it is moved", () => {
    const strip = stepSheet(show(stripOf("b"), "x"), uriOf("x"), -1);

    expect(describeStrip(strip)).toBe("x* b");
  });

  it("goes to the nearest sheet when the active one closes", () => {
    const strip = activate(stripOf("a", "b", "c"), uriOf("b"));

    expect(describeStrip(closeSheet(strip, uriOf("b")))).toBe("a c*");
    expect(describeStrip(closeSheet(stripOf("a", "b"), uriOf("b")))).toBe("a*");
    expect(describeStrip(closeSheet(strip, uriOf("a")))).toBe("b* c");
  });

  it("puts a newly saved file where its unnamed sheet lay", () => {
    const strip = activate(stripOf("a", "unnamed", "c"), uriOf("unnamed"));

    expect(describeStrip(replaceSheet(strip, uriOf("unnamed"), uriOf("named")))).toBe("a named* c");
    expect(describeStrip(replaceSheet(strip, uriOf("unnamed"), uriOf("c")))).toBe("a c*");
  });
});

const WINDOW = 1_000;

function contentOf(change: Partial<SheetContent> = {}): SheetContent {
  return { view: "text", columns: 40, columnWidth: 8, hasNotes: false, height: 0, ...change };
}

function stripFrom(left: number, ...widths: number[]): PlacedStrip {
  return placeStrip(widths, { index: 0, left });
}

describe("how wide a sheet is", () => {
  const widthOf = (change: Partial<SheetContent>, windowWidth = WINDOW): number =>
    sizeAlone(contentOf(change), windowWidth).whole;

  it("fills the window with one whole sheet, or with two halves side by side", () => {
    const room = WINDOW - 2 * SIDE_ROOM;

    expect(widthOf({ width: "window" })).toBe(room);
    expect(2 * widthOf({ width: "half" }) + SHEET_GAP).toBeCloseTo(room, -1);
  });

  it("keeps a half a half, and a width set by hand as it is, when the window changes", () => {
    expect(widthOf({ width: "half" }, 1_600)).toBeGreaterThan(widthOf({ width: "half" }));
    expect(widthOf({ width: 1_400 }, 1_600)).toBe(1_400);
    expect(widthOf({ width: 1_400 })).toBe(1_400);
  });

  it("does not let a few freak lines decide how wide a sheet starts", () => {
    const usual = Array.from({ length: 99 }, (_, index) => 40 + (index % 40));

    expect(columnsToFit([...usual, 4_000])).toBeLessThan(80);
    expect(columnsToFit([...usual, 90])).toBe(90);
    expect(columnsToFit([0, 0, 0])).toBe(0);
  });

  it("gives answers room from their own sheet, and grows only when the text gets too narrow", () => {
    const roomy = contentOf({ width: 900 });

    expect(sizeAlone({ ...roomy, hasNotes: true }, WINDOW).whole).toBe(900);
    expect(sizeAlone(contentOf({ width: 400, hasNotes: true }), WINDOW)).toEqual({
      whole: 680,
      paper: 340,
      notes: 340,
    });
  });
});

describe("two sheets that share the window", () => {
  const ROOM = WINDOW - 2 * SIDE_ROOM;
  const quiet = { hasNotes: false };
  const answered = { hasNotes: true };

  it.each([0.5, 0.3, 0.9, 0, 1])("fill it together, however they share it (%s)", (share) => {
    const [left, right] = sizesOfPair(share, [quiet, quiet], WINDOW);

    expect(left.whole + PAIR_GAP + right.whole).toBe(ROOM);
    expect(Math.min(left.whole, right.whole)).toBeGreaterThanOrEqual(260);
  });

  it("leaves the other one where it is when one gets answers", () => {
    const [left, right] = sizesOfPair(0.5, [quiet, quiet], WINDOW);
    const [leftAfter, rightAfter] = sizesOfPair(0.5, [quiet, answered], WINDOW);

    expect(leftAfter).toEqual(left);
    expect(rightAfter.whole).toBe(right.whole);
    expect(rightAfter.notes).toBeGreaterThan(0);
  });

  it("lays answers over the text of a narrow one rather than squeezing it away", () => {
    const [, { whole, paper, notes }] = sizesOfPair(0.65, [quiet, answered], WINDOW);

    expect(paper).toBe(Math.min(whole, 340));
    expect(notes).toBeGreaterThanOrEqual(220);
  });
});

describe("where the strip may rest", () => {
  const leftsAfter = (strip: PlacedStrip, shift: number | undefined): readonly number[] =>
    strip.places.map((sheet) => sheet.left + (shift ?? Number.NaN));

  it("lines a sheet's edge up with the window's edge when it stops near", () => {
    const strip = stripFrom(-640, 640, 700, 640, 640);

    expect(leftsAfter(strip, restNear(strip, WINDOW, {}))[1]).toBe(SIDE_ROOM);
  });

  it("reaches further ahead of the movement than behind it, and leaves the rest alone", () => {
    const strip = stripFrom(-560, 640, 1_400, 640);
    const step = SIDE_ROOM - strip.places[1]!.left;

    expect(step).toBe(-68);
    expect(restNear(strip, WINDOW, { direction: -1 })).toBe(step);
    expect(restNear(strip, WINDOW, { direction: 1 })).toBeUndefined();
  });

  it("centres neighbours that almost fill the window, so the room is even on both sides", () => {
    const strip = stripFrom(-660, 640, 310, 300, 300, 640);
    const lefts = leftsAfter(strip, restNear(strip, WINDOW, {}));

    expect(lefts[1]).toBe(WINDOW - (lefts[3]! + 300));
    expect(leftsAfter(strip, shiftToShow(strip, WINDOW, 1))).toEqual(lefts);
  });

  it("stops at the first and the last sheet, and centres a strip that fits", () => {
    const long = whereStripRests(stripFrom(SIDE_ROOM, 640, 700, 640), WINDOW);
    expect(long.largest).toBe(0);
    expect(leftsAfter(stripFrom(SIDE_ROOM, 640, 700, 640), long.smallest)[2]).toBe(
      WINDOW - SIDE_ROOM - 640,
    );

    const short = whereStripRests(stripFrom(0, 300, 300), WINDOW);
    expect(short.smallest).toBe((WINDOW - 624) / 2);
    expect(short.largest).toBe(short.smallest);
  });

  it("moves no further than needed to show a sheet", () => {
    const strip = stripFrom(SIDE_ROOM, 440, 700, 440);

    expect(shiftToShow(strip, WINDOW, 0)).toBe(0);
    expect(leftsAfter(strip, shiftToShow(strip, WINDOW, 1))[1]).toBe(WINDOW - SIDE_ROOM - 700);
  });

  it("shows the left edge of a sheet that is wider than the window", () => {
    const strip = stripFrom(SIDE_ROOM, 640, 2_000, 640);

    expect(leftsAfter(strip, shiftToShow(strip, WINDOW, 1))[1]).toBe(SIDE_ROOM);
  });
});

describe("turning the wheel sideways", () => {
  function startWheel(isRestNear: boolean) {
    const moved: number[] = [];
    const wheel = new SidewaysWheel({
      move: (distance) => moved.push(distance),
      catchRest: () => isRestNear,
    });
    let atMs = 1_000;
    const turn = (...distances: number[]): void => {
      for (const distance of distances) {
        wheel.turn(distance, (atMs += 16), false);
      }
    };
    return { moved, turn };
  }

  it("holds a slow movement at a sheet's edge until it is pushed a little more", () => {
    const { moved, turn } = startWheel(true);
    turn(30, 20, 6);
    expect(moved).toEqual([30, 20, 6]);

    turn(5, 5);
    expect(moved).toHaveLength(3);
    turn(30);
    expect(moved.at(-1)).toBe(40);
  });

  it("does not hold a movement that has nothing to line up with", () => {
    const { moved, turn } = startWheel(false);
    turn(30, 20, 6, 5, 5);

    expect(moved).toEqual([30, 20, 6, 5, 5]);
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

  it("brings a strip thrown past its end back to the end", () => {
    const moving: Moving = { value: 900, speed: 4_000 };

    const seconds = secondsUntilStill((frame) =>
      glideWithin(moving, { smallest: 0, largest: 1_000 }, frame),
    );

    expect(moving.value).toBe(1_000);
    expect(seconds).toBeLessThan(2);
  });

  it.each([
    ["before the start", -140, 0],
    ["past the end", 1_140, 1_000],
  ])("rests exactly at the edge after being pulled %s", (_where, from, edge) => {
    const moving: Moving = { value: from, speed: 0 };
    secondsUntilStill((frame) => glideWithin(moving, { smallest: 0, largest: 1_000 }, frame));
    expect(moving).toEqual({ value: edge, speed: 0 });
  });
});
