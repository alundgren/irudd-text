import type { DocumentUri } from "../packages/core/src/index.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  EMPTY_STRIP,
  activate,
  closeSheet,
  keep,
  moveSheet,
  replaceSheet,
  showLoose,
  type StripState,
} from "../apps/desktop/src/renderer/strip/strip-model.ts";
import {
  cameraFor,
  cameraLimits,
  indexAtDrop,
  layOut,
  overviewZoom,
  SMALLEST_ZOOM,
} from "../apps/desktop/src/renderer/strip/strip-layout.ts";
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

  it("keeps the loose sheet when it is moved", () => {
    const strip = moveSheet(show(stripOf("a", "b"), "x"), uriOf("x"), 0);

    expect(describeStrip(strip)).toBe("x* a b");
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

describe("where sheets lie", () => {
  const layout = layOut([
    { width: 600, notesWidth: 0 },
    { width: 700, notesWidth: 340 },
    { width: 600, notesWidth: 0 },
  ]);

  it("lays sheets side by side with room for notes", () => {
    expect(layout.sheets.map((sheet) => sheet.left)).toEqual([0, 630, 1_700]);
    expect(layout.width).toBe(2_300);
  });

  it("centres a sheet that fits and shows the left edge of one that does not", () => {
    expect(cameraFor(layout.sheets[0]!, 1_000, 1)).toBe(300);
    expect(cameraFor(layout.sheets[1]!, 1_000, 1)).toBe(630 + 500 - 14);
  });

  it("lets you reach every sheet and no farther", () => {
    const limits = cameraLimits(layout, 1_000, 1);

    expect(limits.smallest).toBe(300);
    expect(limits.largest).toBe(2_000);
  });

  it("drops a sheet between the ones on either side of it", () => {
    expect(indexAtDrop(layout, 0, 300)).toBe(0);
    expect(indexAtDrop(layout, 0, 1_100)).toBe(1);
    expect(indexAtDrop(layout, 0, 5_000)).toBe(2);
    expect(indexAtDrop(layout, 2, -50)).toBe(0);
  });

  it("does not shrink a long strip until its names are unreadable", () => {
    const long = layOut(Array.from({ length: 60 }, () => ({ width: 700, notesWidth: 0 })));

    expect(overviewZoom(long, 1_200)).toBe(SMALLEST_ZOOM);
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
