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
