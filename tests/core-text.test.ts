import { describe, expect, it } from "vite-plus/test";
import { StringText, createChangeSet, detectLineEnding, type TextChange } from "@irudd-text/core";

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function randomChanges(baseLength: number, rand: () => number): TextChange[] {
  const count = Math.floor(rand() * 4);
  const points: number[] = [];
  for (let i = 0; i < count * 2; i++) {
    points.push(Math.floor(rand() * (baseLength + 1)));
  }
  points.sort((a, b) => a - b);

  const alphabet = ["a", "b", "\n", "\r\n", "å", "ö", "😀", "xyz"];
  const result: TextChange[] = [];
  let cursor = 0;
  for (let i = 0; i + 1 < points.length; i += 2) {
    const from = Math.max(cursor, points[i]!);
    const to = Math.max(from, points[i + 1]!);
    const insertLen = Math.floor(rand() * 3);
    let insert = "";
    for (let k = 0; k < insertLen; k++) {
      insert += alphabet[Math.floor(rand() * alphabet.length)]!;
    }
    if (from === to && insert.length === 0) continue;
    result.push({ from, to, insert });
    cursor = to;
  }
  return result;
}

describe("StringText", () => {
  it("indexes LF, CRLF, and UTF-16 surrogate pairs accurately", () => {
    const doc = StringText.of("alpha\r\nbeta 😀\ngamma");
    expect(doc.lines).toBe(3);
    expect(doc.line(1)).toEqual({ number: 1, from: 0, to: 5, text: "alpha" });
    expect(doc.line(2)).toEqual({ number: 2, from: 7, to: 14, text: "beta 😀" });
    expect(doc.line(3)).toEqual({ number: 3, from: 15, to: 20, text: "gamma" });
    expect(doc.lineAt(6).number).toBe(1);
    expect(doc.lineAt(7).number).toBe(2);
    expect(doc.lineAt(20).number).toBe(3);
    expect(detectLineEnding(doc.toString())).toBe("mixed");
  });

  it("handles an empty document as a single empty line", () => {
    const doc = StringText.of("");
    expect(doc.length).toBe(0);
    expect(doc.lines).toBe(1);
    expect(doc.line(1)).toEqual({ number: 1, from: 0, to: 0, text: "" });
    expect(doc.lineAt(0).number).toBe(1);
  });
});

describe("ChangeSet algebra", () => {
  it("detects overlapping ranges for MCP conflict checks", () => {
    const cs = createChangeSet(10, [{ from: 3, to: 6, insert: "XX" }]);
    expect(cs.touchesRange(0, 2)).toBe(false);
    expect(cs.touchesRange(7, 10)).toBe(false);
    expect(cs.touchesRange(2, 4)).toBe(true);
    expect(cs.touchesRange(4, 5)).toBe(true);
    expect(cs.touchesRange(5, 8)).toBe(true);
    expect(cs.touchesRange(3, 3)).toBe(true);
  });

  it("satisfies invert, compose, and OT map convergence across 500 random trials", () => {
    const rand = createPrng(20261219);
    for (let trial = 0; trial < 500; trial++) {
      let base = "";
      const initLen = Math.floor(rand() * 24);
      for (let k = 0; k < initLen; k++) {
        base += String.fromCharCode(97 + Math.floor(rand() * 6));
      }
      const doc = StringText.of(base);

      const a = createChangeSet(doc.length, randomChanges(doc.length, rand));
      const b = createChangeSet(doc.length, randomChanges(doc.length, rand));

      // Invert roundtrip
      const afterA = doc.apply(a);
      const invA = a.invert(doc);
      expect(afterA.apply(invA).toString()).toBe(doc.toString());

      // Compose equivalence
      const c = createChangeSet(afterA.length, randomChanges(afterA.length, rand));
      expect(doc.apply(a.compose(c)).toString()).toBe(afterA.apply(c).toString());

      // OT convergence: A then B.map(A, +1) === B then A.map(B, -1)
      const left = doc.apply(a).apply(b.map(a, 1));
      const right = doc.apply(b).apply(a.map(b, -1));
      expect(left.toString()).toBe(right.toString());
    }
  });
});
