import type { DocumentUri } from "../packages/core/src/index.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  StashEdge,
  targetInBar,
  targetInPair,
  targetInStash,
  targetInWindow,
  type DropTarget,
} from "../apps/desktop/src/renderer/sheets/drop-targets.ts";
import { Pinch } from "../apps/desktop/src/renderer/sheets/pinch.ts";
import { SwipeUp } from "../apps/desktop/src/renderer/sheets/swipe-up.ts";
import type { WheelStep } from "../apps/desktop/src/renderer/sheets/wheel-steps.ts";

const uriOf = (name: string): DocumentUri => `file:///${name}`;
const [A, B, C] = [uriOf("a"), uriOf("b"), uriOf("c")];

function inWindow(...shown: readonly DocumentUri[]) {
  return { shown, loneAt: "full" } as const;
}

function describeTarget(target: DropTarget): string {
  if (target.kind === "window") {
    return target.at;
  }
  if (target.kind === "stash") {
    return `before ${target.before?.replace("file:///", "") ?? "nothing"}`;
  }
  return target.kind;
}

describe("what a file in hand is over", () => {
  const PARTS = [0, 0.3, 0.5, 0.7, 1];

  it("is the left, the whole or the right of the window", () => {
    expect(PARTS.map((part) => describeTarget(targetInWindow(part, inWindow(A), B)))).toEqual([
      "left",
      "left",
      "full",
      "right",
      "right",
    ]);
  });

  it("is its own place when it already fills the window or holds that side", () => {
    expect(PARTS.map((part) => describeTarget(targetInWindow(part, inWindow(A), A)))).toEqual(
      PARTS.map(() => "home"),
    );
    expect(PARTS.map((part) => describeTarget(targetInWindow(part, inWindow(A, B), B)))).toEqual([
      "left",
      "left",
      "full",
      "home",
      "home",
    ]);
  });

  it("is only ever the other side for one of two moved by its top edge", () => {
    expect(PARTS.map((part) => describeTarget(targetInPair(part, inWindow(A, B), A)))).toEqual([
      "home",
      "home",
      "right",
      "right",
      "right",
    ]);
  });

  it("is any other place at the bottom of the stash for a file that is alone in the window", () => {
    const over = (loneAt: "left" | "full"): readonly string[] =>
      [0, 0.5, 1].map((part) => describeTarget(targetInBar(part, { shown: [A], loneAt }, A)));

    expect(over("full")).toEqual(["left", "home", "right"]);
    expect(over("left")).toEqual(["home", "full", "right"]);
  });

  it("is a place in the stash, between the others", () => {
    const over = (index: number, heldUri: DocumentUri): string =>
      describeTarget(targetInStash(index, { places: [A, B, C], heldUri }));

    expect([0, 1, 2].map((index) => over(index, B))).toEqual([
      "before a",
      "home",
      "before nothing",
    ]);
    expect([0, 2, 3].map((index) => over(index, uriOf("new")))).toEqual([
      "before a",
      "before c",
      "before nothing",
    ]);
  });
});

describe("pulling a file up to the stash", () => {
  it("counts from where you took hold, so a touch on the top edge is not a pull", () => {
    const edge = new StashEdge(30);

    expect([30, 20, 9, 5, 0].map((y) => edge.isReachedAt(y))).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it("lets you go back to the edge once you have been well below it", () => {
    const edge = new StashEdge(30);
    edge.isReachedAt(200);

    expect(edge.isReachedAt(60)).toBe(true);
    expect(edge.isReachedAt(70)).toBe(false);
  });
});

describe("swiping a file up", () => {
  const touchpad = (deltaY: number): WheelStep => ({
    deltaMode: 0,
    deltaX: 0,
    deltaY,
    wheelDeltaX: 0,
    wheelDeltaY: -3 * deltaY,
  });
  const wheel = (steps: number): WheelStep => ({
    deltaMode: 0,
    deltaX: 0,
    deltaY: 100 * steps,
    wheelDeltaX: 0,
    wheelDeltaY: -120 * steps,
  });

  function turnEvery(ms: number, ...steps: readonly WheelStep[]): readonly string[] {
    const swipe = new SwipeUp();
    return steps.map((step, index) => swipe.turn(step, 1_000 + index * ms));
  }

  it("puts it away once, however long the touchpad goes on by itself", () => {
    const steps = turnEvery(16, ...Array.from({ length: 20 }, () => touchpad(25)));

    expect(steps.filter((step) => step === "far enough")).toHaveLength(1);
    expect(steps.at(-1)).toBe("after it");
  });

  it("follows a touchpad even through a step that looks like a mouse wheel's", () => {
    const swipe = new SwipeUp();
    swipe.turn(touchpad(35), 1_000);
    swipe.turn({ ...touchpad(100), wheelDeltaY: -120 }, 1_016);

    expect(swipe.pulled).toBe(135);
  });

  it("takes two steps up with a mouse wheel, and none down", () => {
    expect(turnEvery(300, wheel(-1), wheel(-1))).toEqual(["pulled", "far enough"]);
    expect(turnEvery(300, wheel(1), wheel(1), wheel(1))).toEqual(["pulled", "pulled", "pulled"]);
  });

  it("starts over when you stop halfway, and lets you take it back", () => {
    expect(turnEvery(600, touchpad(100), touchpad(100))).toEqual(["pulled", "pulled"]);
    expect(turnEvery(16, touchpad(140), touchpad(-140), touchpad(140))).toEqual([
      "pulled",
      "pulled",
      "pulled",
    ]);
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
