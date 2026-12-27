import assert from "node:assert/strict";
import { describe, expect, it } from "vite-plus/test";
import { RopeText, createChangeSet, type Text } from "@irudd-text/core";

const MAX_LEAF_LENGTH = 2_048;
const FILLED_LEAF_LENGTH = 1_536;
const MIN_LEAF_LENGTH = 512;
const MAX_CHILDREN = 32;
const FILLED_CHILDREN = 24;
const MIN_CHILDREN = 8;
const GROWTH_FACTOR = MIN_CHILDREN - 1;
const RANDOM_DOCUMENT_ROUNDS = 8;
const EDITS_PER_DOCUMENT = 200;

type Node = {
  readonly length: number;
  readonly lineBreaks: number;
} & ({ readonly text: string } | { readonly children: readonly Node[] });

function rootOf(text: Text): Node {
  return (text as unknown as { readonly root: Node }).root;
}

function isBranch(node: Node): node is Node & { readonly children: readonly Node[] } {
  return "children" in node;
}

function inspect(root: Node): { height: number; leaves: number } {
  let level = [root];
  let height = 0;
  while (true) {
    const branches = isBranch(level[0]!);
    const min = branches ? MIN_CHILDREN : MIN_LEAF_LENGTH;
    const max = branches ? MAX_CHILDREN : MAX_LEAF_LENGTH;
    const next: Node[] = [];
    let previous: number | undefined;
    for (const node of level) {
      assert.equal(isBranch(node), branches, "unequal leaf depth");
      const width = isBranch(node) ? node.children.length : node.length;
      assert.ok(width <= max, "overflow");
      if (previous !== undefined) {
        assert.ok(
          Math.min(previous, width) >= min || previous + width > max,
          `mergeable neighbours at depth ${height}: ${previous}, ${width}`,
        );
      }
      previous = width;
      if (isBranch(node)) {
        assert.ok(width >= (node === root ? 2 : 1), "invalid arity");
        assert.equal(
          node.length,
          node.children.reduce((sum, child) => sum + child.length, 0),
        );
        assert.equal(
          node.lineBreaks,
          node.children.reduce((sum, child) => sum + child.lineBreaks, 0),
        );
        next.push(...node.children);
      } else {
        assert.ok(node === root || width > 0, "empty non-root leaf");
        assert.equal(node.length, node.text.length);
        assert.equal(node.lineBreaks, node.text.split("\n").length - 1);
      }
    }
    if (!branches) {
      assert.ok(level.length >= GROWTH_FACTOR ** (height - 1), "height certificate");
      return { height, leaves: level.length };
    }
    height++;
    level = next;
  }
}

function edit(text: Text, from: number, to: number, insert: string): Text {
  return text.apply(createChangeSet(text.length, [{ from, to, insert }]));
}

function ropeWithUnaryNeighbour(groups: readonly number[][]): Text {
  const leaf = { text: "x".repeat(MIN_LEAF_LENGTH), length: MIN_LEAF_LENGTH, lineBreaks: 0 };
  const branch = (children: readonly Node[]): Node => ({
    length: children.reduce((sum, child) => sum + child.length, 0),
    lineBreaks: 0,
    children,
  });
  const root = branch(
    groups.map((widths) => branch(widths.map((width) => branch(Array<Node>(width).fill(leaf))))),
  );
  return Reflect.construct(RopeText, [root]) as Text;
}

describe("RopeText level balance", () => {
  it("copies only the edit path when typing into a leaf with room", () => {
    const initial = RopeText.of("x".repeat(48 * FILLED_LEAF_LENGTH));
    const at = FILLED_CHILDREN * FILLED_LEAF_LENGTH;
    const updated = edit(initial, at, at, "\n😀");
    const before = rootOf(initial);
    const after = rootOf(updated);
    assert.ok(isBranch(before) && isBranch(after));
    assert.equal(before.children[0], after.children[0]);
    assert.notEqual(before.children[1], after.children[1]);
    expect(updated.lineAt(at + 1).number).toBe(2);
    expect(initial.lines).toBe(1);
    inspect(after);
  });

  it("merges leaves across a parent boundary after a shrink", () => {
    const size = FILLED_LEAF_LENGTH;
    const original = RopeText.of("x".repeat(48 * size));
    const extra = "y".repeat(MAX_LEAF_LENGTH - size);
    const wider = edit(original, 22 * size + 1, 22 * size + 1, extra);
    const end = 24 * size + extra.length;
    const from = end - size + MIN_LEAF_LENGTH - 1;
    const result = edit(wider, from, end, "");
    expect(result.toString()).toBe(wider.slice(0, from) + wider.slice(end));
    expect(inspect(rootOf(result)).leaves).toBe(47);
    expect(inspect(rootOf(wider)).leaves).toBe(48);
  });

  it("reaches the third neighbour on either side of a unary branch", () => {
    const regular = (count: number) => Array<number>(count).fill(FILLED_CHILDREN);
    for (const groups of [
      [regular(1), regular(32), regular(1), regular(32)],
      [regular(1), [...regular(30), 32, 1], [32], regular(32)],
    ]) {
      const lastGroupSize = MAX_CHILDREN * FILLED_CHILDREN * MIN_LEAF_LENGTH;
      const mirrored = groups.toReversed().map((group) => group.toReversed());
      for (const shape of [groups, mirrored]) {
        const initial = ropeWithUnaryNeighbour(shape);
        const offset = shape === groups ? initial.length - lastGroupSize : lastGroupSize - 1;
        inspect(rootOf(initial));
        const result = edit(initial, offset, offset + 1, "");
        inspect(rootOf(result));
        expect(result.toString()).toBe("x".repeat(initial.length - 1));
      }
    }
  });

  it("handles overlapping endpoint windows, forks, and empty results", () => {
    const content = "x".repeat(48 * FILLED_LEAF_LENGTH);
    const original = RopeText.of(content);
    const middle = content.length / 2;
    const empty = edit(original, 0, original.length, "");
    expect(empty.toString()).toBe("");
    inspect(rootOf(empty));
    const regrown = edit(empty, 0, 0, content);
    expect(regrown.equals(original)).toBe(true);
    inspect(rootOf(regrown));
    const changed = original.apply(
      createChangeSet(original.length, [
        { from: 0, to: 1, insert: "a" },
        { from: middle - 1, to: middle + 1, insert: "\n😀" },
        { from: content.length, to: content.length, insert: "b" },
      ]),
    );
    expect(changed.toString()).toBe(
      "a" + content.slice(1, middle - 1) + "\n😀" + content.slice(middle + 1) + "b",
    );
    inspect(rootOf(changed));
    expect(original.toString()).toBe(content);
  });

  it("packs a short final leaf or branch together with its predecessor", () => {
    const leafTail = RopeText.of("x".repeat(3073));
    const branchTail = RopeText.of("x".repeat(49 * FILLED_LEAF_LENGTH));
    expect(inspect(rootOf(leafTail))).toEqual({ height: 1, leaves: 2 });
    expect(inspect(rootOf(branchTail))).toEqual({ height: 2, leaves: 49 });
  });

  it("collapses the rope after the adversarial 48 public edits", () => {
    for (const height of [2, 3]) {
      const initialLength = FILLED_LEAF_LENGTH * FILLED_CHILDREN ** height;
      const regions = Array<number>(FILLED_CHILDREN).fill(initialLength / FILLED_CHILDREN);
      const initial = RopeText.of("x".repeat(initialLength));
      let current: Text = initial;
      const offset = (index: number) => regions.slice(0, index).reduce((a, b) => a + b, 0);
      const insertion = "y".repeat(
        (MAX_CHILDREN - FILLED_CHILDREN) * FILLED_LEAF_LENGTH * FILLED_CHILDREN ** (height - 2),
      );

      for (let index = 0; index < FILLED_CHILDREN; index++) {
        const from = offset(index) + 1;
        current = edit(current, from, from, insertion);
        regions[index]! += insertion.length;
        inspect(rootOf(current));
      }

      const order = [
        ...Array.from({ length: MIN_CHILDREN }, (_, index) => index),
        ...Array.from({ length: MIN_CHILDREN }, (_, index) => FILLED_CHILDREN - 1 - index),
        ...Array.from(
          { length: FILLED_CHILDREN - 2 * MIN_CHILDREN },
          (_, index) => MIN_CHILDREN + index,
        ),
      ];
      for (const index of order) {
        const start = offset(index);
        current = edit(current, start + 1, start + regions[index]!, "");
        regions[index] = 1;
        inspect(rootOf(current));
      }

      expect(current.toString()).toBe("x".repeat(FILLED_CHILDREN));
      expect(inspect(rootOf(current))).toEqual({ height: 0, leaves: 1 });
      expect(initial.length).toBe(initialLength);
      expect(initial.charCodeAt(initialLength - 1)).toBe(120);
      expect(inspect(rootOf(initial)).height).toBe(height);
    }
  });

  it("preserves balance, text, line measures, and older versions under mixed edits", () => {
    let seed = 0x1234abcd;
    const randomBelow = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    const pattern = "x".repeat(78) + "\n😀ø";
    const passage = (length: number) =>
      pattern.repeat(Math.ceil(length / pattern.length)).slice(0, length);
    for (let round = 0; round < RANDOM_DOCUMENT_ROUNDS; round++) {
      let expected = passage(120_000 + randomBelow(100_000));
      let current: Text = RopeText.of(expected);
      const retained: { readonly text: Text; readonly content: string }[] = [];
      inspect(rootOf(current));
      for (let step = 0; step < EDITS_PER_DOCUMENT; step++) {
        const from = randomBelow(expected.length + 1);
        const limit =
          step % 5 === 0 ? expected.length - from : Math.min(256, expected.length - from);
        const to = from + randomBelow(limit + 1);
        const insert = passage(randomBelow(step % 5 === 0 ? 120_000 : 512));
        if (step % 25 === 0) retained.push({ text: current, content: expected });
        current = edit(current, from, to, insert);
        expected = expected.slice(0, from) + insert + expected.slice(to);
        expect(current.length).toBe(expected.length);
        expect(current.toString()).toBe(expected);
        expect(current.lines).toBe(expected.split("\n").length);
        const offset = randomBelow(expected.length + 1);
        expect(current.charCodeAt(offset)).toBe(expected.charCodeAt(offset));
        const line = current.lineAt(offset);
        const lineFrom = offset === 0 ? 0 : expected.lastIndexOf("\n", offset - 1) + 1;
        const lineTo = expected.indexOf("\n", offset);
        expect(line.from).toBe(lineFrom);
        expect(line.to).toBe(lineTo < 0 ? expected.length : lineTo);
        expect(line.text).toBe(expected.slice(line.from, line.to));
        inspect(rootOf(current));
      }
      for (const version of retained) {
        expect(version.text.toString()).toBe(version.content);
        inspect(rootOf(version.text));
      }
    }
  });
});
