import { describe, expect, it } from "vite-plus/test";
import {
  HUMAN_ACTOR_ID,
  StringText,
  applyEdit,
  applyLocalReplicaEdit,
  createChangeSet,
  createDocumentState,
  createOptimisticReplica,
} from "../packages/core/src/index.ts";
import {
  formatBufferRead,
  serializeForDisk,
  translateStructuredEdits,
} from "../packages/authority/src/index.ts";

describe("translateStructuredEdits", () => {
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

  it("rejects overlapping matches and supports whole-buffer replace including empty buffers", () => {
    const doc = StringText.of("alpha\nbeta\ngamma\ndelta\n");

    const overlappingMatches = translateStructuredEdits(doc, [
      { kind: "match", oldText: "alpha\nbeta", newText: "AB" },
      { kind: "match", oldText: "beta\ngamma", newText: "BG" },
    ]);
    expect(overlappingMatches.ok).toBe(false);
    if (!overlappingMatches.ok) {
      expect(overlappingMatches.message).toContain("overlap");
    }

    const mixedReplace = translateStructuredEdits(doc, [
      { kind: "replace", text: "whole" },
      { kind: "match", oldText: "alpha", newText: "A" },
    ]);
    expect(mixedReplace.ok).toBe(false);

    const emptyDoc = StringText.of("");
    const populated = translateStructuredEdits(emptyDoc, [
      { kind: "replace", text: "first\r\nsecond\rthird\n" },
    ]);
    expect(populated.ok).toBe(true);
    if (populated.ok) {
      const applied = emptyDoc.apply(createChangeSet(emptyDoc.length, populated.changes));
      expect(applied.toString()).toBe("first\nsecond\nthird\n");
    }
  });

  it("resolves multiple disjoint match edits simultaneously and normalizes CRLF to LF without double-CR on save", () => {
    const doc = StringText.of("line1\nline2\nline3\nline4\n");
    const result = translateStructuredEdits(doc, [
      { kind: "match", oldText: "line1\r\n", newText: "expanded1a\r\nexpanded1b\r\n" },
      { kind: "match", oldText: "line3", newText: "LINE3" },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const applied = doc.apply(createChangeSet(doc.length, result.changes)).toString();
      expect(applied).toBe("expanded1a\nexpanded1b\nline2\nLINE3\nline4\n");
      const crlfDisk = serializeForDisk(applied, { lineEnding: "crlf", hasBom: false });
      expect(crlfDisk).not.toContain("\r\r\n");
      expect(crlfDisk).toBe("expanded1a\r\nexpanded1b\r\nline2\r\nLINE3\r\nline4\r\n");
    }

    const replica = createOptimisticReplica("a\r\nb\r\n", 0);
    const local = applyLocalReplicaEdit(replica, {
      changes: [{ from: 2, to: 2, insert: "x\r\ny\rz" }],
    });
    expect(local.replica.displayText.toString()).toBe("a\nx\ny\nzb\n");
  });

  it("bounds conflictRegion output on whole-buffer replace conflicts in large files", () => {
    const bigContent = `${Array.from({ length: 300 }, (_, i) => `line-${i + 1}-payload`).join("\n")}\n`;
    const initial = createDocumentState({
      uri: "untitled:big-conflict",
      content: bigContent,
      loadId: "load-big",
    });
    const humanEdit = applyEdit(initial, {
      actorId: HUMAN_ACTOR_ID,
      baseRev: 0,
      changes: [{ from: 0, to: 6, insert: "EDITED" }],
      mode: "rebase",
    });
    expect(humanEdit.ok).toBe(true);
    if (!humanEdit.ok) return;

    const conflictingReplace = applyEdit(humanEdit.state, {
      actorId: "agent-1",
      baseRev: 0,
      changes: [{ from: 0, to: initial.text.length, insert: "rewritten" }],
      mode: "reject-on-overlap",
    });
    expect(conflictingReplace.ok).toBe(false);
    if (!conflictingReplace.ok) {
      expect(conflictingReplace.reason).toBe("conflict");
      expect(conflictingReplace.conflictRegion).toBeDefined();
      expect(
        conflictingReplace.conflictRegion!.endLine - conflictingReplace.conflictRegion!.startLine,
      ).toBeLessThan(40);
      expect(conflictingReplace.conflictRegion!.currentText.length).toBeLessThanOrEqual(4_096);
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
