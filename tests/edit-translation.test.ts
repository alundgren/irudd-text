import { describe, expect, it } from "vite-plus/test";
import { StringText, createChangeSet, createDocumentState } from "../packages/core/src/index.ts";
import { formatBufferRead, translateStructuredEdits } from "../packages/authority/src/index.ts";

describe("translateStructuredEdits", () => {
  it("rejects duplicate zero-width edits targeting the same empty line", () => {
    const doc = StringText.of("first\n\nthird\n");
    const result = translateStructuredEdits(doc, [
      { kind: "lines", startLine: 2, endLine: 2, text: "A" },
      { kind: "lines", startLine: 2, endLine: 2, text: "B" },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("overlap");
    }
  });

  it("handles match occurrence selection, ambiguity, missing matches, and out-of-range occurrence", () => {
    const doc = StringText.of("foo bar foo baz foo\n");

    const ambiguous = translateStructuredEdits(doc, [
      { kind: "match", oldText: "foo", newText: "FOO" },
    ]);
    expect(ambiguous.ok).toBe(false);

    const second = translateStructuredEdits(doc, [
      { kind: "match", oldText: "foo", newText: "FOO", occurrence: 2 },
    ]);
    expect(second.ok).toBe(true);
    if (second.ok) {
      const applied = doc.apply(createChangeSet(doc.length, second.changes));
      expect(applied.toString()).toBe("foo bar FOO baz foo\n");
    }

    const outOfRange = translateStructuredEdits(doc, [
      { kind: "match", oldText: "foo", newText: "FOO", occurrence: 4 },
    ]);
    expect(outOfRange.ok).toBe(false);

    const missing = translateStructuredEdits(doc, [
      { kind: "match", oldText: "qux", newText: "QUX" },
    ]);
    expect(missing.ok).toBe(false);

    const emptyOld = translateStructuredEdits(doc, [{ kind: "match", oldText: "", newText: "x" }]);
    expect(emptyOld.ok).toBe(false);
  });

  it("rejects overlapping line ranges, overlapping match+line edits, and out-of-range line bounds", () => {
    const doc = StringText.of("alpha\nbeta\ngamma\ndelta\n");

    const overlappingLines = translateStructuredEdits(doc, [
      { kind: "lines", startLine: 1, endLine: 2, text: "A\nB" },
      { kind: "lines", startLine: 2, endLine: 3, text: "B2\nC" },
    ]);
    expect(overlappingLines.ok).toBe(false);

    const overlappingMatchAndLine = translateStructuredEdits(doc, [
      { kind: "lines", startLine: 2, endLine: 2, text: "BETA" },
      { kind: "match", oldText: "beta", newText: "beta2" },
    ]);
    expect(overlappingMatchAndLine.ok).toBe(false);

    const reversedLines = translateStructuredEdits(doc, [
      { kind: "lines", startLine: 3, endLine: 2, text: "bad" },
    ]);
    expect(reversedLines.ok).toBe(false);

    const pastEnd = translateStructuredEdits(doc, [
      { kind: "lines", startLine: 1, endLine: 99, text: "bad" },
    ]);
    expect(pastEnd.ok).toBe(false);
  });

  it("resolves multiple disjoint edits simultaneously against the base snapshot", () => {
    const doc = StringText.of("line1\nline2\nline3\nline4\n");
    const result = translateStructuredEdits(doc, [
      { kind: "lines", startLine: 1, endLine: 1, text: "expanded1a\nexpanded1b" },
      { kind: "lines", startLine: 3, endLine: 3, text: "LINE3" },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const applied = doc.apply(createChangeSet(doc.length, result.changes));
      expect(applied.toString()).toBe("expanded1a\nexpanded1b\nline2\nLINE3\nline4\n");
    }
  });
});

describe("formatBufferRead UTF-8 truncation", () => {
  it("truncates over-long multi-byte UTF-8 lines on code-point boundaries without U+FFFD", () => {
    const content = `${"😀漢".repeat(300)}\nsecond\n`;
    const state = createDocumentState({
      uri: "untitled:utf8",
      content,
      loadId: "load-utf8",
    });

    for (const maxBytes of [1024, 1025, 1026, 1027, 1028, 1029, 1030]) {
      const read = formatBufferRead(state, { startLine: 1, endLine: 2, maxBytes });
      expect(read.loadId).toBe("load-utf8");
      expect(read.truncated).toBe(true);
      expect(read.lines.length).toBe(1);
      const text = read.lines[0]!.text;
      expect(text).not.toContain("\uFFFD");
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(maxBytes);
      expect(Buffer.byteLength(text, "utf8")).toBeGreaterThanOrEqual(maxBytes - 3);
      expect(content.startsWith(text)).toBe(true);
    }
  });
});
