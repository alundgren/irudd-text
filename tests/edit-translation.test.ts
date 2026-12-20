import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  HUMAN_ACTOR_ID,
  StringText,
  applyEdit,
  applyLocalReplicaEdit,
  createChangeSet,
  createDocumentState,
  createOptimisticReplica,
  createSelection,
} from "../packages/core/src/index.ts";
import {
  AuthorityService,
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
      const crDisk = serializeForDisk("one\ntwo\n", { lineEnding: "cr", hasBom: false });
      expect(crDisk).toBe("one\ntwo\n");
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
      expect(conflictingReplace.conflictRegion!.truncated).toBe(true);
      expect(
        conflictingReplace.conflictRegion!.endLine - conflictingReplace.conflictRegion!.startLine,
      ).toBeLessThan(40);
      expect(conflictingReplace.conflictRegion!.currentText.length).toBeLessThanOrEqual(4_096);
    }
  });
});

describe("replace edit cursor/undo preservation and conflict truncation", () => {
  it("keeps endLine aligned with truncated currentText on oversized single lines", () => {
    const longFirstLine = createDocumentState({
      uri: "untitled:long-line-conflict",
      content: `${"x".repeat(10_000)}\nline2\nline3\n`,
      loadId: "load-long",
    });
    const editedLong = applyEdit(longFirstLine, {
      actorId: HUMAN_ACTOR_ID,
      baseRev: 0,
      changes: [{ from: 0, to: 1, insert: "Y" }],
      mode: "rebase",
    });
    expect(editedLong.ok).toBe(true);
    if (!editedLong.ok) return;
    const conflictLong = applyEdit(editedLong.state, {
      actorId: "agent-1",
      baseRev: 0,
      changes: [{ from: 0, to: 5, insert: "ZZZZZ" }],
      mode: "reject-on-overlap",
    });
    expect(conflictLong.ok).toBe(false);
    if (!conflictLong.ok) {
      expect(conflictLong.conflictRegion?.startLine).toBe(1);
      expect(conflictLong.conflictRegion?.endLine).toBe(1);
      expect(conflictLong.conflictRegion?.truncated).toBe(true);
      expect(conflictLong.conflictRegion?.currentText.length).toBe(4_096);
    }
  });

  it("preserves human cursor and undo across a replace edit and handles identical-text replace", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-replace-undo-"));
    const filePath = path.join(dir, "sample.txt");
    await fs.writeFile(filePath, "line one\nline two\nline three\nline four\n", "utf8");
    const authority = new AuthorityService({
      stateDir: path.join(dir, "state"),
      enableDiskWatcher: false,
    });
    try {
      const opened = await authority.openFile(filePath);
      const humanInsert = authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 18, to: 18, insert: "X" }],
        selectionAfter: createSelection(19, 19),
      });
      expect(humanInsert.applied).toBe(true);

      const agentReplace = authority.editBuffer({
        uri: opened.uri,
        actorId: "agent-1",
        loadId: opened.loadId,
        baseRev: humanInsert.rev,
        edits: [{ kind: "replace", text: "line one\nline two\nXline three\nline FOUR\n" }],
      });
      expect(agentReplace.applied).toBe(true);

      const afterReplace = authority.getBufferSnapshot(opened.uri)!;
      expect(afterReplace.selection).toEqual({ anchor: 19, head: 19 });
      expect(afterReplace.content).toBe("line one\nline two\nXline three\nline FOUR\n");

      const noopReplace = authority.editBuffer({
        uri: opened.uri,
        actorId: "agent-1",
        loadId: opened.loadId,
        baseRev: afterReplace.summary.rev,
        edits: [{ kind: "replace", text: afterReplace.content }],
      });
      expect(noopReplace.applied).toBe(true);
      expect(noopReplace.rev).toBe(afterReplace.summary.rev);

      const staleIdenticalConflict = authority.editBuffer({
        uri: opened.uri,
        actorId: "agent-1",
        loadId: opened.loadId,
        baseRev: 0,
        edits: [{ kind: "replace", text: "line one\nline two\nline three\nline four\n" }],
      });
      expect(staleIdenticalConflict.applied).toBe(false);
      expect(staleIdenticalConflict.conflict).toBe(true);

      const undone = authority.undo(opened.uri, HUMAN_ACTOR_ID);
      expect(undone.applied).toBe(true);
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe(
        "line one\nline two\nline three\nline FOUR\n",
      );
    } finally {
      authority.close();
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

describe("minimal match edits", () => {
  it("emits minimal changes for match edits while still rejecting overlapping matched spans", () => {
    const doc = StringText.of(
      "header\nconst greeting = 'hello world'\nconst middle = true\nconst count = 1\n",
    );

    const appendSemicolon = translateStructuredEdits(doc, [
      {
        kind: "match",
        oldText: "const greeting = 'hello world'",
        newText: "const greeting = 'hello world';",
      },
    ]);
    expect(appendSemicolon).toEqual({
      ok: true,
      changes: [{ from: 37, to: 37, insert: ";" }],
    });

    const multiLine = translateStructuredEdits(doc, [
      {
        kind: "match",
        oldText: "const greeting = 'hello world'\nconst middle = true\nconst count = 1",
        newText: "const greeting = 'hello world';\nconst middle = true\nconst count = 10",
      },
    ]);
    expect(multiLine).toEqual({
      ok: true,
      changes: [
        { from: 37, to: 37, insert: ";" },
        { from: 73, to: 73, insert: "0" },
      ],
    });

    const noopMatch = translateStructuredEdits(doc, [
      {
        kind: "match",
        oldText: "const count = 1",
        newText: "const count = 1",
      },
    ]);
    expect(noopMatch).toEqual({ ok: true, changes: [] });

    const overlappingSpansWithDisjointDiffs = translateStructuredEdits(
      StringText.of("alpha beta gamma"),
      [
        { kind: "match", oldText: "alpha beta", newText: "ALPHA beta" },
        { kind: "match", oldText: "beta gamma", newText: "beta GAMMA" },
      ],
    );
    expect(overlappingSpansWithDisjointDiffs.ok).toBe(false);
    if (!overlappingSpansWithDisjointDiffs.ok) {
      expect(overlappingSpansWithDisjointDiffs.message).toContain("overlap");
    }
  });
});

describe("match edit undo and rebase preservation", () => {
  it("preserves human undo on the same line and rebases stale match edits on untouched parts of the matched block", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-match-minimal-"));
    const filePath = path.join(dir, "sample.ts");
    await fs.writeFile(filePath, "const mesage = 'hello'\n", "utf8");
    const authority = new AuthorityService({
      stateDir: path.join(dir, "state"),
      enableDiskWatcher: false,
    });
    try {
      const opened = await authority.openFile(filePath);

      const humanFixTypo = authority.applyRawChanges({
        uri: opened.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev: opened.rev,
        changes: [{ from: 9, to: 9, insert: "s" }],
        selectionAfter: createSelection(10, 10),
      });
      expect(humanFixTypo.applied).toBe(true);
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("const message = 'hello'\n");

      const staleAgentAppend = authority.editBuffer({
        uri: opened.uri,
        actorId: "agent-1",
        loadId: opened.loadId,
        baseRev: opened.rev,
        edits: [
          {
            kind: "match",
            oldText: "const mesage = 'hello'",
            newText: "const mesage = 'hello';",
          },
        ],
      });
      expect(staleAgentAppend.applied).toBe(true);
      expect(staleAgentAppend.rebased).toBe(true);
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("const message = 'hello';\n");
      expect(authority.getBufferSnapshot(opened.uri)?.selection).toEqual({
        anchor: 10,
        head: 10,
      });

      const staleOverlappingAgentEdit = authority.editBuffer({
        uri: opened.uri,
        actorId: "agent-1",
        loadId: opened.loadId,
        baseRev: opened.rev,
        edits: [
          {
            kind: "match",
            oldText: "const mesage = 'hello'",
            newText: "const msg = 'hello'",
          },
        ],
      });
      expect(staleOverlappingAgentEdit.applied).toBe(false);
      expect(staleOverlappingAgentEdit.conflict).toBe(true);

      const currentAgentEdit = authority.editBuffer({
        uri: opened.uri,
        actorId: "agent-1",
        loadId: opened.loadId,
        baseRev: staleAgentAppend.rev,
        edits: [
          {
            kind: "match",
            oldText: "const message = 'hello';",
            newText: "const message = 'hi';",
          },
        ],
      });
      expect(currentAgentEdit.applied).toBe(true);
      expect(currentAgentEdit.rebased).toBe(false);
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("const message = 'hi';\n");

      const revBeforeNoop = authority.getBufferSnapshot(opened.uri)!.summary.rev;
      const noopCurrent = authority.editBuffer({
        uri: opened.uri,
        actorId: "agent-1",
        loadId: opened.loadId,
        baseRev: revBeforeNoop,
        edits: [
          {
            kind: "match",
            oldText: "const message = 'hi';",
            newText: "const message = 'hi';",
          },
        ],
      });
      expect(noopCurrent.applied).toBe(true);
      expect(noopCurrent.rev).toBe(revBeforeNoop);

      const noopStale = authority.editBuffer({
        uri: opened.uri,
        actorId: "agent-1",
        loadId: opened.loadId,
        baseRev: opened.rev,
        edits: [
          {
            kind: "match",
            oldText: "const mesage = 'hello'",
            newText: "const mesage = 'hello'",
          },
        ],
      });
      expect(noopStale.applied).toBe(true);
      expect(noopStale.rev).toBe(revBeforeNoop);

      const undone = authority.undo(opened.uri, HUMAN_ACTOR_ID);
      expect(undone.applied).toBe(true);
      expect(authority.getBufferSnapshot(opened.uri)?.content).toBe("const mesage = 'hi';\n");
    } finally {
      authority.close();
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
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
