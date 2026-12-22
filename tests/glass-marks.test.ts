import type { Mark } from "../packages/authority/src/index.ts";
import { RopeText, createChangeSet } from "../packages/core/src/index.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  isLargeEnough,
  markFollowing,
  placeShape,
  pointsToDraw,
  stackNotes,
  toTextPoints,
  type TextGrid,
} from "../apps/desktop/src/renderer/glass/mark-geometry.ts";
import { outlineOf } from "../apps/desktop/src/renderer/preview/outline.ts";

const CONTENT = "one\ntwo\nthree\nfour\nfive\n";

function gridOf(content: string, columnWidth = 10): TextGrid {
  return { text: RopeText.of(content), lineHeight: 20, columnWidth, textLeft: 50 };
}

function boxOver(grid: TextGrid, fromY: number, toY: number): Mark {
  return {
    markId: "m",
    number: 1,
    kind: "box",
    space: "text",
    uri: "file:///a.ts",
    words: "",
    ...toTextPoints(grid, "box", [
      { x: 60, y: fromY },
      { x: 160, y: toY },
    ]),
  };
}

describe("marks on text", () => {
  it("ties a box to the whole lines it touches", () => {
    const grid = gridOf(CONTENT);
    const mark = boxOver(grid, 25, 55);

    expect(CONTENT.slice(mark.anchor?.from, mark.anchor?.to)).toBe("two\nthree");
    expect(pointsToDraw(mark, grid)).toEqual([
      { x: 60, y: 20 },
      { x: 160, y: 60 },
    ]);
  });

  it("follows its lines when text is added above, and grows with text added inside", () => {
    const grid = gridOf(CONTENT);
    const mark = boxOver(grid, 25, 55);
    const added = createChangeSet(CONTENT.length, [
      { from: 0, to: 0, insert: "zero\n" },
      { from: 7, to: 7, insert: "\nnew" },
    ]);

    const moved = markFollowing(mark, "file:///a.ts", added);

    expect(pointsToDraw(moved, gridOf("zero\none\ntwo\nnew\nthree\nfour\nfive\n"))).toEqual([
      { x: 60, y: 40 },
      { x: 160, y: 100 },
    ]);
    expect(markFollowing(mark, "file:///other.ts", added)).toBe(mark);
  });

  it("keeps its columns when the text size changes", () => {
    const mark = boxOver(gridOf(CONTENT), 25, 55);

    expect(pointsToDraw(mark, gridOf(CONTENT, 20)).map((point) => point.x)).toEqual([70, 270]);
  });

  it("ties an arrow to the line it starts on, even when it points up", () => {
    const grid = gridOf(CONTENT);

    const { anchor, points } = toTextPoints(grid, "arrow", [
      { x: 60, y: 70 },
      { x: 90, y: 5 },
    ]);

    expect(CONTENT.slice(anchor.from, anchor.to)).toBe("four");
    expect(points[1]?.y).toBeCloseTo(-2.75);
  });

  it("ignores a slip of the hand", () => {
    expect(
      isLargeEnough("box", [
        { x: 1, y: 1 },
        { x: 4, y: 3 },
      ]),
    ).toBe(false);
    expect(
      isLargeEnough("box", [
        { x: 1, y: 1 },
        { x: 40, y: 3 },
      ]),
    ).toBe(true);
    expect(isLargeEnough("text", [{ x: 1, y: 1 }])).toBe(true);
  });

  it("draws every kind of mark", () => {
    const points = [
      { x: 0, y: 0 },
      { x: 50, y: 40 },
    ];

    expect(placeShape("line", points).path).toBe("M0,0L50,40");
    expect(placeShape("arrow", points).path).toContain("M0,0L50,40M");
    expect(placeShape("box", points)).toMatchObject({ left: 0, right: 50, top: 0, bottom: 40 });
  });

  it("stacks notes that would lie on top of each other", () => {
    const tops = stackNotes(
      [
        { key: "low", wantedTop: 30, height: 50 },
        { key: "high", wantedTop: 10, height: 100 },
        { key: "far", wantedTop: 900, height: 10 },
      ],
      12,
    );

    expect([...tops]).toEqual([
      ["high", 10],
      ["low", 122],
      ["far", 900],
    ]);
  });
});

describe("what is in a file", () => {
  const outline = (name: string, content: string): string[] =>
    outlineOf(name, RopeText.of(content)).map((entry) => `${entry.line} ${entry.name}`);

  it("lists headings outside code", () => {
    expect(outline("a.md", "# One\n```\n# no\n```\n## `Two` ##\n")).toEqual(["1 One", "5 Two"]);
  });

  it("lists what a script declares at its top level", () => {
    expect(
      outline(
        "a.ts",
        "import x from 'y';\nexport class Desk {\n  open() {}\n}\nexport async function go() {}\ntype A = 1;\nconst f = (a: number) => a;\n",
      ),
    ).toEqual(["2 Desk", "5 go", "6 A", "7 f"]);
  });

  it("has nothing to say about a file it cannot read", () => {
    expect(outline("a.log", "a: 1\nb: 2\n")).toEqual([]);
  });
});
