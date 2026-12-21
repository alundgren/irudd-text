import { describe, expect, it } from "vite-plus/test";
import {
  RopeText,
  createChangeSet,
  detectLineEnding,
  type Text,
  type TextChange,
} from "@irudd-text/core";

const LCG_MULTIPLIER = 1664525;
const LCG_INCREMENT = 1013904223;
const UINT32_MODULUS = 0x100000000;
const LOWERCASE_A_CHAR_CODE = 97;
const RANDOM_CONVERGENCE_TRIALS = 500;
const RANDOM_DOCUMENT_ROUNDS = 12;
const EDITS_PER_DOCUMENT = 120;
const INSERT_FRAGMENTS = ["a", "b", "\n", "\r\n", "å", "ö", "😀", "xyz"];

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * LCG_MULTIPLIER + LCG_INCREMENT) >>> 0;
    return state / UINT32_MODULUS;
  };
}

function buildRandomText(maxLength: number, nextRandom: () => number): string {
  const length = Math.floor(nextRandom() * maxLength);
  let output = "";
  for (let index = 0; index < length; index++) {
    output += String.fromCharCode(LOWERCASE_A_CHAR_CODE + Math.floor(nextRandom() * 6));
  }
  return output;
}

function buildRandomChanges(baseLength: number, nextRandom: () => number): TextChange[] {
  const spanCount = Math.floor(nextRandom() * 4);
  const boundaries: number[] = [];
  for (let index = 0; index < spanCount * 2; index++) {
    boundaries.push(Math.floor(nextRandom() * (baseLength + 1)));
  }
  boundaries.sort((left, right) => left - right);

  const changes: TextChange[] = [];
  let cursor = 0;
  for (let index = 0; index + 1 < boundaries.length; index += 2) {
    const from = Math.max(cursor, boundaries[index]!);
    const to = Math.max(from, boundaries[index + 1]!);
    const fragmentCount = Math.floor(nextRandom() * 3);
    let insert = "";
    for (let step = 0; step < fragmentCount; step++) {
      insert += INSERT_FRAGMENTS[Math.floor(nextRandom() * INSERT_FRAGMENTS.length)]!;
    }
    if (from === to && insert.length === 0) continue;
    changes.push({ from, to, insert });
    cursor = to;
  }
  return changes;
}

describe("RopeText", () => {
  it("indexes lines and UTF-16 surrogate pairs accurately", () => {
    const document = RopeText.of("alpha\nbeta 😀\ngamma");
    expect(document.lines).toBe(3);
    expect(document.line(1)).toEqual({ number: 1, from: 0, to: 5, text: "alpha" });
    expect(document.line(2)).toEqual({ number: 2, from: 6, to: 13, text: "beta 😀" });
    expect(document.line(3)).toEqual({ number: 3, from: 14, to: 19, text: "gamma" });
    expect(document.lineAt(5).number).toBe(1);
    expect(document.lineAt(6).number).toBe(2);
    expect(document.lineAt(19).number).toBe(3);
  });

  it("matches a plain string through random edits of every size, and leaves older versions alone", () => {
    const nextRandom = createSeededRandom(1712);
    const randomBelow = (limit: number): number => Math.floor(nextRandom() * limit);
    const passage = (length: number): string => {
      let output = "";
      while (output.length < length) {
        output += nextRandom() < 0.1 ? "\n" : INSERT_FRAGMENTS[randomBelow(2) * 6]!;
        if (nextRandom() < 0.02) output += "x".repeat(randomBelow(5_000));
      }
      return output;
    };
    for (let round = 0; round < RANDOM_DOCUMENT_ROUNDS; round++) {
      let expected = passage(randomBelow(120_000));
      let actual: Text = RopeText.of(expected);
      const older: { readonly text: Text; readonly content: string }[] = [];
      for (let step = 0; step < EDITS_PER_DOCUMENT; step++) {
        const from = randomBelow(expected.length + 1);
        const reach = nextRandom() < 0.1 ? expected.length : 30;
        const to = Math.min(expected.length, from + randomBelow(reach + 1));
        const insert = passage(nextRandom() < 0.1 ? randomBelow(60_000) : randomBelow(12));
        older.push({ text: actual, content: expected });
        actual = actual.apply(createChangeSet(expected.length, [{ from, to, insert }]));
        expected = expected.slice(0, from) + insert + expected.slice(to);

        const offset = randomBelow(expected.length + 1);
        const lineFrom = expected.lastIndexOf("\n", offset - 1) + 1;
        const nextBreak = expected.indexOf("\n", offset);
        const lineTo = nextBreak < 0 ? expected.length : nextBreak;
        const line = actual.lineAt(offset);
        expect(actual.length).toBe(expected.length);
        expect([line.from, line.to]).toEqual([offset === 0 ? 0 : lineFrom, lineTo]);
        expect(line.text === expected.slice(line.from, line.to)).toBe(true);
        expect(actual.line(line.number).from).toBe(line.from);
        expect(actual.charCodeAt(offset)).toBe(expected.charCodeAt(offset));
      }
      expect(actual.toString() === expected).toBe(true);
      expect(actual.lines).toBe(expected.split("\n").length);
      expect(actual.equals(RopeText.of(expected))).toBe(true);
      for (const version of older) {
        expect(version.text.toString() === version.content).toBe(true);
        expect(version.text.equals(actual)).toBe(version.content === expected);
      }
    }
  });

  it("reads a very long line once, however often its text is used", () => {
    const line = RopeText.of("x".repeat(100_000)).line(1);
    let visited = 0;
    while (visited < line.text.length) {
      visited++;
    }
    expect(visited).toBe(100_000);
  }, 1_000);

  it("tells two texts of the same length and line count apart", () => {
    const content = "some words\n".repeat(5_000);
    const changed = `${content.slice(0, 30_000)}#${content.slice(30_001)}`;
    expect(RopeText.of(content).equals(RopeText.of(changed))).toBe(false);
    expect(RopeText.of(content).equals(RopeText.of(content))).toBe(true);
  });

  it("handles an empty document as a single empty line", () => {
    const document = RopeText.of("");
    expect(document.length).toBe(0);
    expect(document.lines).toBe(1);
    expect(document.line(1)).toEqual({ number: 1, from: 0, to: 0, text: "" });
    expect(document.lineAt(0).number).toBe(1);
  });

  it("preserves LF, CRLF, CR, mixed line endings, and leading BOM across edits", () => {
    const samples = [
      { content: "one\ntwo\n", expectedEnding: "lf" },
      { content: "one\r\ntwo\r\n", expectedEnding: "crlf" },
      { content: "one\rtwo\r", expectedEnding: "cr" },
      { content: "\uFEFFone\r\ntwo\nthree", expectedEnding: "mixed" },
      { content: "one\r\ntwo\rthree\r\n", expectedEnding: "mixed" },
      { content: "one\ntwo\rthree\n", expectedEnding: "mixed" },
    ] as const;

    for (const sample of samples) {
      const document = RopeText.of(sample.content);
      expect(detectLineEnding(document.toString())).toBe(sample.expectedEnding);
      expect(document.toString()).toBe(sample.content);

      const changeSet = createChangeSet(document.length, [
        { from: document.length, to: document.length, insert: "!" },
      ]);
      const edited = document.apply(changeSet);
      expect(edited.toString()).toBe(`${sample.content}!`);
      expect(edited.apply(changeSet.invert(document)).toString()).toBe(sample.content);
    }
  });
});

describe("ChangeSet algebra", () => {
  it("detects overlapping ranges symmetrically across deletes, inserts, and replacements", () => {
    const replaceSet = createChangeSet(10, [{ from: 3, to: 6, insert: "XX" }]);
    expect(replaceSet.touchesRange(0, 2)).toBe(false);
    expect(replaceSet.touchesRange(7, 10)).toBe(false);
    expect(replaceSet.touchesRange(2, 4)).toBe(true);
    expect(replaceSet.touchesRange(4, 5)).toBe(true);
    expect(replaceSet.touchesRange(5, 8)).toBe(true);
    expect(replaceSet.touchesRange(3, 3)).toBe(true);
    expect(replaceSet.touchesRange(6, 6)).toBe(true);
    expect(replaceSet.touchesRange(0, 3)).toBe(true);
    expect(replaceSet.touchesRange(6, 10)).toBe(true);

    const deleteSet = createChangeSet(10, [{ from: 3, to: 6, insert: "" }]);
    expect(deleteSet.touchesRange(0, 2)).toBe(false);
    expect(deleteSet.touchesRange(7, 10)).toBe(false);
    expect(deleteSet.touchesRange(0, 3)).toBe(true);
    expect(deleteSet.touchesRange(3, 3)).toBe(true);
    expect(deleteSet.touchesRange(6, 6)).toBe(true);
    expect(deleteSet.touchesRange(6, 10)).toBe(true);

    const insertSet = createChangeSet(10, [{ from: 5, to: 5, insert: "ZZ" }]);
    expect(insertSet.touchesRange(0, 4)).toBe(false);
    expect(insertSet.touchesRange(6, 10)).toBe(false);
    expect(insertSet.touchesRange(0, 5)).toBe(true);
    expect(insertSet.touchesRange(5, 5)).toBe(true);
    expect(insertSet.touchesRange(5, 10)).toBe(true);
  });

  it("maps positions accurately across start, interior, and end boundaries for both associations", () => {
    const insertMid = createChangeSet(10, [{ from: 5, to: 5, insert: "XYZ" }]);
    expect(insertMid.mapPos(4, -1)).toBe(4);
    expect(insertMid.mapPos(4, 1)).toBe(4);
    expect(insertMid.mapPos(5, -1)).toBe(5);
    expect(insertMid.mapPos(5, 1)).toBe(8);
    expect(insertMid.mapPos(6, -1)).toBe(9);
    expect(insertMid.mapPos(10, 1)).toBe(13);

    const insertStart = createChangeSet(5, [{ from: 0, to: 0, insert: "AB" }]);
    expect(insertStart.mapPos(0, -1)).toBe(0);
    expect(insertStart.mapPos(0, 1)).toBe(2);

    const insertEnd = createChangeSet(5, [{ from: 5, to: 5, insert: "AB" }]);
    expect(insertEnd.mapPos(5, -1)).toBe(5);
    expect(insertEnd.mapPos(5, 1)).toBe(7);

    const replaceMid = createChangeSet(10, [{ from: 5, to: 8, insert: "XX" }]);
    expect(replaceMid.mapPos(5, -1)).toBe(5);
    expect(replaceMid.mapPos(5, 1)).toBe(7);
    expect(replaceMid.mapPos(6, -1)).toBe(5);
    expect(replaceMid.mapPos(6, 1)).toBe(7);
    expect(replaceMid.mapPos(8, -1)).toBe(5);
    expect(replaceMid.mapPos(8, 1)).toBe(7);
    expect(replaceMid.mapPos(9, 1)).toBe(8);

    const deleteMid = createChangeSet(10, [{ from: 5, to: 8, insert: "" }]);
    expect(deleteMid.mapPos(5, -1)).toBe(5);
    expect(deleteMid.mapPos(5, 1)).toBe(5);
    expect(deleteMid.mapPos(6, 1)).toBe(5);
    expect(deleteMid.mapPos(8, 1)).toBe(5);
    expect(deleteMid.mapPos(9, 1)).toBe(6);
  });

  it("satisfies invert, compose, and OT map convergence across random trials", () => {
    const nextRandom = createSeededRandom(20261219);
    for (let trial = 0; trial < RANDOM_CONVERGENCE_TRIALS; trial++) {
      const document = RopeText.of(buildRandomText(24, nextRandom));
      const firstChangeSet = createChangeSet(
        document.length,
        buildRandomChanges(document.length, nextRandom),
      );
      const secondChangeSet = createChangeSet(
        document.length,
        buildRandomChanges(document.length, nextRandom),
      );

      const afterFirst = document.apply(firstChangeSet);
      const inverseOfFirst = firstChangeSet.invert(document);
      expect(afterFirst.apply(inverseOfFirst).toString()).toBe(document.toString());

      const followUpChangeSet = createChangeSet(
        afterFirst.length,
        buildRandomChanges(afterFirst.length, nextRandom),
      );
      expect(document.apply(firstChangeSet.compose(followUpChangeSet)).toString()).toBe(
        afterFirst.apply(followUpChangeSet).toString(),
      );

      const leftBranch = document
        .apply(firstChangeSet)
        .apply(secondChangeSet.map(firstChangeSet, 1));
      const rightBranch = document
        .apply(secondChangeSet)
        .apply(firstChangeSet.map(secondChangeSet, -1));
      expect(leftBranch.toString()).toBe(rightBranch.toString());
    }
  });
});
