import { describe, expect, it } from "vite-plus/test";
import { RopeText } from "@irudd-text/core";
import { findCode } from "../apps/desktop/src/renderer/walk/find-code.ts";
import { changedLines } from "../apps/desktop/src/renderer/walk/line-changes.ts";
import { readWalk } from "../apps/desktop/src/renderer/walk/walk.ts";
import { historyOf, valueOf } from "../apps/desktop/src/renderer/walk/watch.ts";

function walkWith(...steps: readonly object[]) {
  return readWalk(JSON.stringify({ title: "A walk", steps }));
}

describe("reading a walk", () => {
  it("says everything that is wrong, and where", () => {
    expect(readWalk("{").problems).toHaveLength(1);
    expect(readWalk('{"title": "Empty", "steps": []}').problems).toEqual([
      expect.stringContaining("at least one step"),
    ]);
    const { walk, problems = [] } = walkWith(
      { id: "a", title: "One", colour: "red" },
      { id: "a", draw: [{ of: "missing" }] },
      { id: "b", title: "Lanes", draw: [{ lanes: [], messages: [{ from: "x", to: "y" }] }] },
    );
    expect(walk).toBeUndefined();
    const all = problems.join("\n");
    expect(all).toContain("colour");
    expect(all).toContain('no drawing named "missing"');
    expect(all).toContain("not a lane");
    expect(all).toContain("same id");
    expect(all).toContain("title");
  });

  it("refuses paths out of its folder, half lines and drawings without a size", () => {
    const wrongPaths = ["C:/a.ts", "file:///a.ts", "/a.ts", "//server/a.ts", "a\\b.ts"];
    for (const file of wrongPaths) {
      expect(walkWith({ id: "a", title: "a", code: { file, line: 1 } }).problems).toHaveLength(1);
    }
    for (const line of [0, 1.5, -3]) {
      const reading = walkWith({ id: "a", title: "a", code: { file: "a.ts", line } });
      expect(reading.problems).toEqual([expect.stringContaining("whole number")]);
    }
    const flat = { width: 0, height: 10, boxes: [], links: [] };
    expect(walkWith({ id: "a", title: "a", draw: [flat] }).problems).toHaveLength(1);
    let tree: object = { id: "leaf", text: "leaf" };
    for (let depth = 0; depth < 5_000; depth++) {
      tree = { id: String(depth), text: "", children: [tree] };
    }
    expect(walkWith({ id: "a", title: "a", draw: [{ tree }] }).problems).toHaveLength(1);
  });

  it("lets a box open another walk, and nothing else", () => {
    const walkWithBox = (more: object) =>
      walkWith({
        id: "a",
        title: "a",
        draw: [{ width: 10, height: 10, boxes: [{ id: "b", x: 0, y: 0, w: 5, h: 5, ...more }] }],
      });
    expect(walkWithBox({ walk: "more/other.walk.json" }).walk).toBeDefined();
    expect(walkWithBox({ walk: "src/a.ts" }).problems).toEqual([
      expect.stringContaining(".walk.json"),
    ]);
    expect(walkWithBox({ file: "src/a.ts" }).problems).toHaveLength(1);
  });

  it("changes, removes and adds parts of a named drawing for one step only", () => {
    const { walk } = readWalk(
      JSON.stringify({
        title: "Named",
        drawings: {
          map: {
            width: 100,
            height: 50,
            boxes: [
              { id: "a", x: 0, y: 0, w: 10, h: 10, text: "A" },
              { id: "b", x: 20, y: 0, w: 10, h: 10, text: "B" },
            ],
            links: [],
          },
        },
        steps: [
          {
            id: "changed",
            title: "Changed",
            draw: [{ of: "map", change: { a: { tone: "lit" }, b: null } }],
          },
          { id: "plain", title: "Plain", draw: [{ of: "map" }] },
        ],
      }),
    );
    const boxesAt = (index: number) => {
      const drawing = walk?.steps[index]?.drawings[0];
      return drawing?.kind === "shapes"
        ? drawing.shapes.boxes.map(({ id, tone }) => `${id} ${tone}`)
        : [];
    };
    expect(boxesAt(0)).toEqual(["a lit"]);
    expect(boxesAt(1)).toEqual(["a plain", "b plain"]);
  });
});

describe("what changed between two pieces of code", () => {
  const kinds = (before: string, after: string) =>
    changedLines(before, after).map(({ kind, text }) => `${kind} ${text}`);

  it("keeps the lines that stayed, also when there are too many to compare closely", () => {
    expect(kinds("a\nb\nc", "a\nx\nc")).toEqual(["same a", "gone b", "new x", "same c"]);
    const long = (name: string) => Array.from({ length: 9_000 }, (_, line) => `${name}${line}`);
    const lines = kinds(["a", ...long("old")].join("\n"), ["a", ...long("new")].join("\n"));
    expect(lines).toHaveLength(18_001);
    expect(lines[0]).toBe("same a");
  });
});

describe("finding the code of a step", () => {
  const place = { file: "a.ts", line: 2, endLine: 3, now: 3, quote: "two\nthree" };

  it("follows lines that moved, and picks the nearest of several", () => {
    expect(findCode(RopeText.of("one\ntwo\nthree"), place)).toMatchObject({
      line: 2,
      isSame: true,
    });
    const moved = RopeText.of("new\nnew\none\n  two\n  three\nx\nx\nx\nx\ntwo\nthree");
    expect(findCode(moved, place)).toEqual({ line: 4, endLine: 5, now: 5, isSame: true });
  });

  it("stays in the file, and says so, when the lines are gone", () => {
    expect(findCode(RopeText.of("one"), place)).toEqual({
      line: 1,
      endLine: 1,
      now: 1,
      isSame: false,
    });
  });
});

describe("watching a value", () => {
  it("reads inside values, and never what they inherit", () => {
    const values = { "a.b": 1, queue: { pending: [{ insert: "x" }] }, name: "Nice" };
    expect(valueOf(values, "a.b")).toBe(1);
    expect(valueOf(values, "queue.pending[0].insert")).toBe("x");
    expect(valueOf(values, "queue.pending.length")).toBe(1);
    expect(valueOf(values, "name.length")).toBe(4);
    expect(valueOf(values, "queue.constructor")).toBeUndefined();
    expect(valueOf(values, "queue.pending.map")).toBeUndefined();
    expect(valueOf(values, "queue + 1")).toBeUndefined();
    expect(valueOf({ "taken.outbound": { baseRev: 3 } }, "taken.outbound.baseRev")).toBe(3);
  });

  it("marks where it changes, across steps that did not record it", () => {
    const { walk } = walkWith(
      { id: "a", title: "a", values: { rev: 1 } },
      { id: "b", title: "b" },
      { id: "c", title: "c", values: { rev: 1 } },
      { id: "d", title: "d", values: { rev: 2 } },
    );
    expect(historyOf(walk!.steps, "rev").map(({ hasChanged }) => hasChanged)).toEqual([
      true,
      false,
      false,
      true,
    ]);
    const { walk: empties } = walkWith(
      ...[null, null, 1, null, 1].map((value, index) => ({
        id: String(index),
        title: "-",
        values: { value },
      })),
    );
    const changes = historyOf(empties!.steps, "value").map(({ hasChanged }) => hasChanged);
    expect(changes).toEqual([true, false, true, true, true]);
  });
});
