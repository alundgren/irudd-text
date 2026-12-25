import type { DocumentUri } from "@irudd-text/core";
import { describe, expect, it } from "vite-plus/test";
import { requireUserDiskReadLaws } from "../simulation/authority/disk-sync-model.ts";
import {
  createFileModel,
  expectationForAgentEdit,
  expectationForHistoryAction,
  expectationForHumanEdit,
  followCommit,
  recordOpened,
  type BufferModel,
  type CommitContext,
} from "../simulation/authority/model.ts";
import { runAuthorityScenario } from "../simulation/authority/world.ts";
import { BrokenRule } from "../simulation/engine/rules.ts";

const TEST_URI = "file:///simulated.txt" as DocumentUri;
const HUMAN = "human";
const AGENT = "agent-simulated";
const DISK = "disk";

function openBuffer(initialText: string): BufferModel {
  const file = createFileModel("/simulated.txt");
  recordOpened(
    file,
    {
      uri: TEST_URI,
      loadId: "load-1",
      rev: 0,
      content: initialText,
      dirty: false,
      hasDiskConflict: false,
      readOnly: false,
      recoveredFromStore: false,
    },
    initialText,
    false,
  );
  return file.buffer!;
}

function applyCommit(
  buffer: BufferModel,
  options: {
    readonly actorId: string;
    readonly changes: readonly {
      readonly from: number;
      readonly to: number;
      readonly insert: string;
    }[];
    readonly humanCaret?: number;
    readonly context?: CommitContext;
  },
): void {
  const caret = options.humanCaret ?? buffer.humanSelection.head;
  const context: CommitContext = options.context ?? {
    kind: "edit",
    groupable: false,
    recordUndo: options.actorId !== DISK,
    timestampMs: 0,
  };
  followCommit(
    buffer,
    {
      kind: "buffer_committed",
      uri: buffer.uri,
      rev: buffer.rev + 1,
      actorId: options.actorId,
      changes: options.changes,
      dirty: true,
      readOnly: false,
      hasDiskConflict: false,
      humanSelection: { anchor: caret, head: caret },
    },
    context,
  );
}

describe("authority simulation model independent checks", () => {
  describe("older-revision human edits", () => {
    it("shifts an older insertion past an intervening insertion at offset 0", () => {
      const buffer = openBuffer("ab");
      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 0, to: 0, insert: "Z" }],
      });

      const expectation = expectationForHumanEdit(buffer, {
        baseRev: 0,
        from: 1,
        to: 1,
        insert: "X",
      });
      expect(expectation.expectedText).toBe("ZaXb");
      expect(expectation.expectedText).not.toBe("ZXab");
    });

    it("preserves intervening text inserted inside a range deleted by an older edit", () => {
      const buffer = openBuffer("abc");
      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 1, to: 1, insert: "Z" }],
      });

      const expectation = expectationForHumanEdit(buffer, {
        baseRev: 0,
        from: 0,
        to: 2,
        insert: "H",
      });
      expect(expectation.expectedText).toBe("ZHc");
    });

    it("places an older insert before replacement text when its anchor character was deleted", () => {
      const buffer = openBuffer("ab");
      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 0, to: 2, insert: "Z" }],
      });

      expect(
        expectationForHumanEdit(buffer, { baseRev: 0, from: 1, to: 1, insert: "H" }).expectedText,
      ).toBe("HZ");
      expect(
        expectationForHumanEdit(buffer, { baseRev: 0, from: 2, to: 2, insert: "H" }).expectedText,
      ).toBe("ZH");
    });
  });

  describe("older-revision agent edits", () => {
    it("rebases non-overlapping match and replace edits to the shifted position", () => {
      const buffer = openBuffer("a\nb\n");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 0, to: 0, insert: "ZZ" }],
      });

      const matchExpectation = expectationForAgentEdit(buffer, {
        baseRev: 0,
        edit: { kind: "match", oldText: "b", newText: "bX" },
      });
      expect(matchExpectation).toEqual({ mustConflict: false, expectedText: "ZZa\nbX\n" });

      const replaceExpectation = expectationForAgentEdit(buffer, {
        baseRev: 0,
        edit: { kind: "replace", text: "a\nbY\n" },
      });
      expect(replaceExpectation).toEqual({ mustConflict: false, expectedText: "ZZa\nbY\n" });
    });

    it("requires conflict when an intervening edit touches or borders the agent range", () => {
      const buffer = openBuffer("abc");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 2, insert: "" }],
      });

      expect(
        expectationForAgentEdit(buffer, {
          baseRev: 0,
          edit: { kind: "replace", text: "aXbc" },
        }),
      ).toEqual({ mustConflict: true, expectedText: undefined });

      expect(
        expectationForAgentEdit(buffer, {
          baseRev: 0,
          edit: { kind: "replace", text: "abXc" },
        }),
      ).toEqual({ mustConflict: true, expectedText: undefined });
    });

    it("requires conflict when a character was deleted and re-inserted since baseRev", () => {
      const buffer = openBuffer("ab");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 0, to: 1, insert: "" }],
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 0, to: 0, insert: "a" }],
      });

      expect(
        expectationForAgentEdit(buffer, {
          baseRev: 0,
          edit: { kind: "replace", text: "Xab" },
        }),
      ).toEqual({ mustConflict: true, expectedText: undefined });
    });

    it("applies without conflict when an intervening insertion was later deleted", () => {
      const buffer = openBuffer("ab");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 1, insert: "Z" }],
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 2, insert: "" }],
      });

      expect(
        expectationForAgentEdit(buffer, {
          baseRev: 0,
          edit: { kind: "replace", text: "aXb" },
        }),
      ).toEqual({ mustConflict: false, expectedText: "aXb" });
    });

    it("honors 1-based occurrence when rebasing a repeated match edit", () => {
      const buffer = openBuffer("a\na\n");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 1, insert: "Z" }],
      });

      expect(
        expectationForAgentEdit(buffer, {
          baseRev: 0,
          edit: { kind: "match", oldText: "a", newText: "aX", occurrence: 2 },
        }),
      ).toEqual({ mustConflict: false, expectedText: "aZ\naX\n" });

      expect(
        expectationForAgentEdit(buffer, {
          baseRev: 0,
          edit: { kind: "match", oldText: "a", newText: "aX", occurrence: 1 },
        }),
      ).toEqual({ mustConflict: true, expectedText: undefined });
    });
  });

  describe("interleaved undo and redo", () => {
    it("predicts split removal and split restoration around an intervening agent edit", () => {
      const buffer = openBuffer("");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 0, to: 0, insert: "ab" }],
        humanCaret: 2,
      });
      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 1, to: 1, insert: "X" }],
        humanCaret: 3,
      });

      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: "X",
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [
          { from: 0, to: 1, insert: "" },
          { from: 2, to: 3, insert: "" },
        ],
        humanCaret: 0,
        context: { kind: "undo", actorId: HUMAN, timestampMs: 100 },
      });

      expect(expectationForHistoryAction(buffer, HUMAN, "redo")).toEqual({
        mustApply: true,
        expectedText: "aXb",
      });
    });

    it("tracks resurrected character neighbors across double undo with a remote edit", () => {
      const buffer = openBuffer("bz");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 2, insert: "" }],
        humanCaret: 1,
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 0, to: 1, insert: "2" }],
        humanCaret: 1,
      });
      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 1, to: 1, insert: "X" }],
        humanCaret: 2,
      });

      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: "bX",
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 0, to: 1, insert: "b" }],
        humanCaret: 1,
        context: { kind: "undo", actorId: HUMAN, timestampMs: 100 },
      });

      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: "bzX",
      });
    });

    it("groups contiguous human inserts within 1000ms and breaks grouping on remote edits or delay", () => {
      const buffer = openBuffer(".");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 0, to: 0, insert: "a" }],
        humanCaret: 1,
        context: { kind: "edit", groupable: true, recordUndo: true, timestampMs: 0 },
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 1, insert: "b" }],
        humanCaret: 2,
        context: { kind: "edit", groupable: true, recordUndo: true, timestampMs: 200 },
      });
      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: ".",
      });

      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 2, to: 2, insert: "c" }],
        humanCaret: 3,
        context: { kind: "edit", groupable: true, recordUndo: true, timestampMs: 1_500 },
      });
      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: "ab.",
      });

      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 4, to: 4, insert: "Z" }],
        humanCaret: 3,
        context: { kind: "edit", groupable: false, recordUndo: true, timestampMs: 1_600 },
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 3, to: 3, insert: "d" }],
        humanCaret: 4,
        context: { kind: "edit", groupable: true, recordUndo: true, timestampMs: 1_700 },
      });
      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: "abc.Z",
      });
    });

    it("preserves remote-edit grouping break on an undo frame exposed after undoing a later edit", async () => {
      const buffer = openBuffer(".");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 0, to: 0, insert: "a" }],
        humanCaret: 1,
        context: { kind: "edit", groupable: true, recordUndo: true, timestampMs: 0 },
      });
      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 2, to: 2, insert: "Z" }],
        humanCaret: 1,
        context: { kind: "edit", groupable: false, recordUndo: true, timestampMs: 50 },
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 1, insert: "b" }],
        humanCaret: 2,
        context: { kind: "edit", groupable: true, recordUndo: true, timestampMs: 100 },
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 2, insert: "" }],
        humanCaret: 1,
        context: { kind: "undo", actorId: HUMAN, timestampMs: 150 },
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 1, insert: "c" }],
        humanCaret: 2,
        context: { kind: "edit", groupable: true, recordUndo: true, timestampMs: 200 },
      });
      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: "a.Z",
      });

      const failure = await runAuthorityScenario([
        {
          kind: "humanEdit",
          file: 0,
          clockAdvanceMs: 0,
          groupable: true,
          atCaret: true,
          positionFraction: 0,
          deleteLength: 0,
          insert: "x",
          revisionsBehind: 0,
        },
        {
          kind: "agentEdit",
          file: 0,
          clockAdvanceMs: 50,
          useStaleLoadId: false,
          asLineMatch: false,
          positionFraction: 1,
          deleteLength: 0,
          insert: "Z",
          revisionsBehind: 0,
        },
        {
          kind: "humanEdit",
          file: 0,
          clockAdvanceMs: 50,
          groupable: true,
          atCaret: true,
          positionFraction: 0,
          deleteLength: 0,
          insert: "y",
          revisionsBehind: 0,
        },
        { kind: "undo", file: 0, clockAdvanceMs: 50, actor: "human" },
        {
          kind: "humanEdit",
          file: 0,
          clockAdvanceMs: 50,
          groupable: true,
          atCaret: true,
          positionFraction: 0,
          deleteLength: 0,
          insert: "w",
          revisionsBehind: 0,
        },
        { kind: "undo", file: 0, clockAdvanceMs: 50, actor: "human" },
      ]);
      expect(failure).toBeUndefined();
    });

    it("propagates a trailing remote-edit grouping break to the exposed frame when undoing", async () => {
      const buffer = openBuffer(".");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 0, to: 0, insert: "a" }],
        humanCaret: 1,
        context: { kind: "edit", groupable: true, recordUndo: true, timestampMs: 0 },
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 1, insert: "b" }],
        humanCaret: 2,
        context: { kind: "edit", groupable: false, recordUndo: true, timestampMs: 50 },
      });
      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 3, to: 3, insert: "Z" }],
        humanCaret: 2,
        context: { kind: "edit", groupable: false, recordUndo: true, timestampMs: 100 },
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 2, insert: "" }],
        humanCaret: 1,
        context: { kind: "undo", actorId: HUMAN, timestampMs: 150 },
      });
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 1, insert: "c" }],
        humanCaret: 2,
        context: { kind: "edit", groupable: true, recordUndo: true, timestampMs: 200 },
      });
      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: "a.Z",
      });

      const failure = await runAuthorityScenario([
        {
          kind: "humanEdit",
          file: 0,
          clockAdvanceMs: 0,
          groupable: true,
          atCaret: true,
          positionFraction: 0,
          deleteLength: 0,
          insert: "x",
          revisionsBehind: 0,
        },
        {
          kind: "humanEdit",
          file: 0,
          clockAdvanceMs: 50,
          groupable: false,
          atCaret: true,
          positionFraction: 0,
          deleteLength: 0,
          insert: "y",
          revisionsBehind: 0,
        },
        {
          kind: "agentEdit",
          file: 0,
          clockAdvanceMs: 50,
          useStaleLoadId: false,
          asLineMatch: false,
          positionFraction: 1,
          deleteLength: 0,
          insert: "Z",
          revisionsBehind: 0,
        },
        { kind: "undo", file: 0, clockAdvanceMs: 50, actor: "human" },
        {
          kind: "humanEdit",
          file: 0,
          clockAdvanceMs: 50,
          groupable: true,
          atCaret: true,
          positionFraction: 0,
          deleteLength: 0,
          insert: "w",
          revisionsBehind: 0,
        },
        { kind: "undo", file: 0, clockAdvanceMs: 50, actor: "human" },
      ]);
      expect(failure).toBeUndefined();
    });

    it("does not propagate remote-edit break when undo cancels the remote edit against the popped frame", async () => {
      const failure = await runAuthorityScenario([
        {
          kind: "humanEdit",
          file: 0,
          clockAdvanceMs: 0,
          groupable: true,
          atCaret: true,
          positionFraction: 0,
          deleteLength: 0,
          insert: "x",
          revisionsBehind: 0,
        },
        {
          kind: "humanEdit",
          file: 0,
          clockAdvanceMs: 50,
          groupable: false,
          atCaret: true,
          positionFraction: 0,
          deleteLength: 0,
          insert: "y",
          revisionsBehind: 0,
        },
        {
          kind: "agentEdit",
          file: 0,
          clockAdvanceMs: 50,
          useStaleLoadId: false,
          asLineMatch: false,
          positionFraction: 0.2,
          deleteLength: 1,
          insert: "",
          revisionsBehind: 0,
        },
        { kind: "undo", file: 0, clockAdvanceMs: 50, actor: "human" },
        {
          kind: "humanEdit",
          file: 0,
          clockAdvanceMs: 50,
          groupable: true,
          atCaret: true,
          positionFraction: 0,
          deleteLength: 0,
          insert: "w",
          revisionsBehind: 0,
        },
        { kind: "undo", file: 0, clockAdvanceMs: 50, actor: "human" },
      ]);
      expect(failure).toBeUndefined();
    });

    it("treats undo as an applied no-op when another actor already deleted the added text", () => {
      const buffer = openBuffer("a");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 1, insert: "H" }],
        humanCaret: 2,
      });
      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 1, to: 2, insert: "Z" }],
        humanCaret: 2,
      });

      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: "aZ",
      });
    });

    it("treats disk commits as remote edits for human undo and redo", () => {
      const buffer = openBuffer("a");
      applyCommit(buffer, {
        actorId: HUMAN,
        changes: [{ from: 1, to: 1, insert: "H" }],
        humanCaret: 2,
      });
      applyCommit(buffer, {
        actorId: DISK,
        changes: [{ from: 0, to: 0, insert: "D" }],
        humanCaret: 3,
      });

      expect(expectationForHistoryAction(buffer, HUMAN, "undo")).toEqual({
        mustApply: true,
        expectedText: "Da",
      });
    });

    it("rejects an undo commit that deletes another actor's character", () => {
      const buffer = openBuffer("a");
      applyCommit(buffer, {
        actorId: AGENT,
        changes: [{ from: 1, to: 1, insert: "Z" }],
      });

      expect(() =>
        applyCommit(buffer, {
          actorId: HUMAN,
          changes: [{ from: 1, to: 2, insert: "" }],
          context: { kind: "undo", actorId: HUMAN, timestampMs: 100 },
        }),
      ).toThrow(BrokenRule);
    });
  });

  describe("user-side disk sync laws", () => {
    it("rejects silently replacing unsaved text on a disk read", () => {
      expect(() =>
        requireUserDiskReadLaws(
          {
            textBefore: "unsaved",
            savedTextBefore: "original",
            readOnlyBefore: false,
            diskText: "external",
            diskReadOnly: false,
          },
          {
            textAfter: "external",
            dirtyAfter: false,
            conflictAfter: false,
            readOnlyAfter: false,
          },
        ),
      ).toThrow(BrokenRule);
    });

    it("rejects failing to raise a conflict when unsaved text diverges from disk", () => {
      expect(() =>
        requireUserDiskReadLaws(
          {
            textBefore: "unsaved",
            savedTextBefore: "original",
            readOnlyBefore: false,
            diskText: "external",
            diskReadOnly: false,
          },
          {
            textAfter: "unsaved",
            dirtyAfter: true,
            conflictAfter: false,
            readOnlyAfter: false,
          },
        ),
      ).toThrow(BrokenRule);
    });

    it("rejects a saved buffer that fails to follow a changed file on disk", () => {
      expect(() =>
        requireUserDiskReadLaws(
          {
            textBefore: "original",
            savedTextBefore: "original",
            readOnlyBefore: false,
            diskText: "external",
            diskReadOnly: false,
          },
          {
            textAfter: "original",
            dirtyAfter: true,
            conflictAfter: false,
            readOnlyAfter: false,
          },
        ),
      ).toThrow(BrokenRule);
    });

    it("accepts all valid user-side outcomes including disk matching unsaved buffer", () => {
      expect(
        requireUserDiskReadLaws(
          {
            textBefore: "edited",
            savedTextBefore: "original",
            readOnlyBefore: false,
            diskText: "edited",
            diskReadOnly: true,
          },
          {
            textAfter: "edited",
            dirtyAfter: false,
            conflictAfter: false,
            readOnlyAfter: true,
          },
        ),
      ).toEqual({
        expectedText: "edited",
        expectedDirty: false,
        expectedConflict: false,
        expectedReadOnly: true,
      });
    });
  });
});
