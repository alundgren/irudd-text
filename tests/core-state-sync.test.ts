import { describe, expect, it } from "vite-plus/test";
import {
  HUMAN_ACTOR_ID,
  StringText,
  applyDiskUpdate,
  applyEdit,
  applyLocalReplicaEdit,
  computeMinimalChangeSet,
  createDocumentState,
  createOptimisticReplica,
  createSelection,
  isDirty,
  markDocumentSaved,
  reconcileAuthorityCommit,
  redoActor,
  resolveDiskConflictKeepBuffer,
  resolveDiskConflictReload,
  takeOutboundReplicaEdit,
  undoActor,
  updateActorSelection,
  type DocumentState,
  type OutboundLocalEdit,
  type TextChange,
} from "../packages/core/src/index.ts";

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function createRandomTextChange(length: number, nextRandom: () => number): TextChange {
  const from = Math.floor(nextRandom() * (length + 1));
  const maxDelete = Math.min(length - from, 6);
  const to = from + Math.floor(nextRandom() * (maxDelete + 1));
  const alphabet = "abcdefXYZ012\n ";
  const insertLength = Math.floor(nextRandom() * 6);
  let insert = "";
  for (let index = 0; index < insertLength; index++) {
    insert += alphabet[Math.floor(nextRandom() * alphabet.length)]!;
  }
  return { from, to, insert };
}

describe("computeMinimalChangeSet", () => {
  it("computes exact minimal multi-hunk diffs without splitting surrogate pairs", () => {
    const before = StringText.of("line1\n😀hello\nline3\nline4\n");
    const after = "line1\n😃hello\nline3\nline4 edited\n";
    const diff = computeMinimalChangeSet(before, after);

    expect(before.apply(diff).toString()).toBe(after);
    expect(diff.toChanges().length).toBe(2);
    expect(diff.toChanges()[0]).toEqual({ from: 6, to: 8, insert: "😃" });
  });

  it("returns an empty ChangeSet for identical text", () => {
    const before = StringText.of("same\ntext");
    const diff = computeMinimalChangeSet(before, "same\ntext");
    expect(diff.empty).toBe(true);
  });

  it("produces surgical hunks for sparse edits on a 3,000-line file and preserves a middle cursor", () => {
    const lines = Array.from({ length: 3_000 }, (_, index) => `line-${index + 1}-payload`);
    const before = StringText.of(`${lines.join("\n")}\n`);
    const updated = [...lines];
    updated[10] = "line-11-UPDATED";
    updated[2_990] = "line-2991-UPDATED";
    const after = `${updated.join("\n")}\n`;

    const diff = computeMinimalChangeSet(before, after);
    expect(before.apply(diff).toString()).toBe(after);
    expect(diff.toChanges().length).toBe(2);

    const middleOffset = before.line(1_500).from + 4;
    const mappedMiddle = diff.mapPos(middleOffset, 1);
    const afterText = StringText.of(after);
    expect(afterText.lineAt(mappedMiddle).number).toBe(1_500);
  });
});

describe("document state concurrency and per-actor undo", () => {
  it("updates clean buffers from disk while preserving human cursor and undo", () => {
    let state = createDocumentState({
      uri: "file:///workspace/demo.txt",
      loadId: "load-demo",
      content: "alpha\nbeta\ngamma\n",
    });
    state = updateActorSelection(state, HUMAN_ACTOR_ID, createSelection(11, 11));

    const humanEdit = applyEdit(state, {
      actorId: HUMAN_ACTOR_ID,
      baseRev: state.rev,
      changes: [{ from: 11, to: 11, insert: "!" }],
      mode: "rebase",
      selectionAfter: createSelection(12, 12),
      timestampMs: 1_000,
    });
    expect(humanEdit.ok).toBe(true);
    if (!humanEdit.ok) return;
    state = markDocumentSaved(humanEdit.state);

    const diskOutcome = applyDiskUpdate(state, "ALPHA\nbeta\n!gamma\n", 2_000);
    expect(diskOutcome.kind).toBe("applied");
    if (diskOutcome.kind !== "applied") return;
    state = diskOutcome.state;

    expect(isDirty(state)).toBe(false);
    expect(state.sessions[HUMAN_ACTOR_ID]?.selection).toEqual({ anchor: 12, head: 12 });

    const undone = undoActor(state, HUMAN_ACTOR_ID, 3_000);
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.state.text.toString()).toBe("ALPHA\nbeta\ngamma\n");
  });

  it("flags disk conflict on dirty buffers and supports reload or keep", () => {
    let state = createDocumentState({
      uri: "file:///workspace/dirty.txt",
      loadId: "load-dirty",
      content: "original\n",
    });
    const humanEdit = applyEdit(state, {
      actorId: HUMAN_ACTOR_ID,
      baseRev: state.rev,
      changes: [{ from: 8, to: 8, insert: " local" }],
      mode: "rebase",
    });
    expect(humanEdit.ok).toBe(true);
    if (!humanEdit.ok) return;
    state = humanEdit.state;

    const conflict = applyDiskUpdate(state, "external disk write\n", 5_000);
    expect(conflict.kind).toBe("conflict");
    expect(conflict.state.text.toString()).toBe("original local\n");
    expect(conflict.state.diskConflict?.diskContent).toBe("external disk write\n");

    const kept = resolveDiskConflictKeepBuffer(conflict.state);
    expect(kept.diskConflict).toBeUndefined();
    expect(isDirty(kept)).toBe(true);

    const reloaded = resolveDiskConflictReload(conflict.state, 6_000);
    expect(reloaded.kind).toBe("applied");
    expect(reloaded.state.text.toString()).toBe("external disk write\n");
    expect(isDirty(reloaded.state)).toBe(false);
  });

  it("ignores disk updates that still match lastSavedContent while the buffer is dirty", () => {
    let state = createDocumentState({
      uri: "file:///workspace/echo.txt",
      loadId: "load-echo",
      content: "saved\n",
    });
    const edited = applyEdit(state, {
      actorId: HUMAN_ACTOR_ID,
      baseRev: state.rev,
      changes: [{ from: 5, to: 5, insert: " + unsaved" }],
      mode: "rebase",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    state = edited.state;

    const echo = applyDiskUpdate(state, "saved\n", 9_000);
    expect(echo.kind).toBe("unchanged");
    expect(echo.state.diskConflict).toBeUndefined();
    expect(isDirty(echo.state)).toBe(true);
  });

  it("normalizes CRLF inserts in applyEdit", () => {
    const state = createDocumentState({
      uri: "file:///workspace/crlf.txt",
      loadId: "load-crlf",
      content: "a\r\nb\r\n",
    });
    const edited = applyEdit(state, {
      actorId: HUMAN_ACTOR_ID,
      baseRev: state.rev,
      changes: [{ from: 2, to: 2, insert: "mid\r\n" }],
      mode: "rebase",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.state.text.toString()).toBe("a\nmid\nb\n");
  });
});

describe("agent edit conflicts and multi-actor undo fuzz", () => {
  it("rebases disjoint agent edits and rejects overlapping edits with conflict context", () => {
    let state = createDocumentState({
      uri: "file:///workspace/agent.ts",
      loadId: "load-agent",
      content: "line1\nline2\nline3\nline4\n",
    });
    const baseRev = state.rev;

    const humanEdit = applyEdit(state, {
      actorId: HUMAN_ACTOR_ID,
      baseRev,
      changes: [{ from: 0, to: 5, insert: "LINE_ONE" }],
      mode: "rebase",
    });
    expect(humanEdit.ok).toBe(true);
    if (!humanEdit.ok) return;
    state = humanEdit.state;

    const disjointAgent = applyEdit(state, {
      actorId: "agent-1",
      baseRev,
      changes: [{ from: 18, to: 23, insert: "LINE_FOUR" }],
      mode: "reject-on-overlap",
    });
    expect(disjointAgent.ok).toBe(true);
    if (!disjointAgent.ok) return;
    state = disjointAgent.state;
    expect(disjointAgent.rebased).toBe(true);
    expect(state.text.toString()).toBe("LINE_ONE\nline2\nline3\nLINE_FOUR\n");

    const overlappingAgent = applyEdit(state, {
      actorId: "agent-2",
      baseRev,
      changes: [{ from: 1, to: 4, insert: "conflict" }],
      mode: "reject-on-overlap",
    });
    expect(overlappingAgent.ok).toBe(false);
    if (overlappingAgent.ok) return;
    expect(overlappingAgent.reason).toBe("conflict");
    expect(overlappingAgent.currentRev).toBe(state.rev);
    expect(overlappingAgent.conflictRegion?.currentText).toContain("LINE_ONE");
  });

  it("keeps multi-actor undo and redo length-safe across 300 randomized interleaved steps", () => {
    const nextRandom = createSeededRandom(2026_12_20);
    let state: DocumentState = createDocumentState({
      uri: "file:///workspace/fuzz.txt",
      loadId: "load-fuzz",
      content: "seed line one\nseed line two\n",
    });

    for (let step = 0; step < 300; step++) {
      const actorId = nextRandom() < 0.5 ? HUMAN_ACTOR_ID : "agent-fuzz";
      const roll = nextRandom();
      if (roll < 0.65) {
        const change = createRandomTextChange(state.text.length, nextRandom);
        const result = applyEdit(state, {
          actorId,
          baseRev: state.rev,
          changes: [change],
          mode: "rebase",
          timestampMs: 10_000 + step * 2_000,
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
          state = result.state;
        }
      } else if (roll < 0.85) {
        const undone = undoActor(state, actorId, 10_000 + step * 2_000);
        state = undone.state;
      } else {
        const redone = redoActor(state, actorId, 10_000 + step * 2_000);
        state = redone.state;
      }
      expect(state.sessions[HUMAN_ACTOR_ID]?.selection.anchor).toBeLessThanOrEqual(
        state.text.length,
      );
      expect(state.sessions[HUMAN_ACTOR_ID]?.selection.head).toBeLessThanOrEqual(state.text.length);
    }
  });
});

describe("optimistic replica convergence fuzz", () => {
  it("converges with authority state across 500 randomized local and remote interleavings", () => {
    const nextRandom = createSeededRandom(90_210);
    let authority = createDocumentState({
      uri: "file:///workspace/replica.txt",
      loadId: "load-replica",
      content: "alpha\nbeta\ngamma\n",
    });
    let replica = createOptimisticReplica(authority.text.toString(), authority.rev);

    const queueToAuthority: OutboundLocalEdit[] = [];
    const queueToReplica: {
      readonly rev: number;
      readonly clientEditId?: string | undefined;
      readonly changeSet: ReturnType<typeof computeMinimalChangeSet>;
    }[] = [];
    let nextClientEditId = 1;

    const flushToAuthority = (): void => {
      const taken = takeOutboundReplicaEdit(replica, `local-${nextClientEditId}`);
      if (taken.outbound) {
        nextClientEditId++;
        replica = taken.replica;
        queueToAuthority.push(taken.outbound);
      }
    };

    for (let step = 0; step < 500; step++) {
      const action = nextRandom();
      if (action < 0.35) {
        const change = createRandomTextChange(replica.displayText.length, nextRandom);
        const local = applyLocalReplicaEdit(replica, { changes: [change] });
        replica = local.replica;
        flushToAuthority();
      } else if (action < 0.6) {
        const remoteChange = createRandomTextChange(authority.text.length, nextRandom);
        const committed = applyEdit(authority, {
          actorId: "agent-remote",
          baseRev: authority.rev,
          changes: [remoteChange],
          mode: "rebase",
        });
        expect(committed.ok).toBe(true);
        if (committed.ok) {
          authority = committed.state;
          queueToReplica.push({
            rev: committed.commit.rev,
            clientEditId: committed.commit.clientEditId,
            changeSet: committed.commit.changeSet,
          });
        }
      } else if (action < 0.8 && queueToAuthority.length > 0) {
        const sent = queueToAuthority.shift()!;
        const committed = applyEdit(authority, {
          actorId: HUMAN_ACTOR_ID,
          baseRev: sent.baseRev,
          clientEditId: sent.clientEditId,
          changes: sent.changes,
          mode: "rebase",
        });
        expect(committed.ok).toBe(true);
        if (committed.ok) {
          authority = committed.state;
          queueToReplica.push({
            rev: committed.commit.rev,
            clientEditId: committed.commit.clientEditId,
            changeSet: committed.commit.changeSet,
          });
        }
      } else if (queueToReplica.length > 0) {
        const commit = queueToReplica.shift()!;
        replica = reconcileAuthorityCommit(replica, commit);
        flushToAuthority();
      }
    }

    while (
      queueToAuthority.length > 0 ||
      queueToReplica.length > 0 ||
      replica.buffered !== undefined
    ) {
      flushToAuthority();
      while (queueToAuthority.length > 0) {
        const sent = queueToAuthority.shift()!;
        const committed = applyEdit(authority, {
          actorId: HUMAN_ACTOR_ID,
          baseRev: sent.baseRev,
          clientEditId: sent.clientEditId,
          changes: sent.changes,
          mode: "rebase",
        });
        expect(committed.ok).toBe(true);
        if (committed.ok) {
          authority = committed.state;
          queueToReplica.push({
            rev: committed.commit.rev,
            clientEditId: committed.commit.clientEditId,
            changeSet: committed.commit.changeSet,
          });
        }
      }
      while (queueToReplica.length > 0) {
        replica = reconcileAuthorityCommit(replica, queueToReplica.shift()!);
      }
    }

    expect(replica.inFlight).toBeUndefined();
    expect(replica.buffered).toBeUndefined();
    expect(replica.baseRev).toBe(authority.rev);
    expect(replica.displayText.toString()).toBe(authority.text.toString());
    expect(replica.baseText.toString()).toBe(authority.text.toString());
  });
});

describe("typing that undo takes back in one step", () => {
  const AGENT = "agent-in-test";
  const TYPING_PAUSE_MS = 200;
  const LONG_PAUSE_MS = 1_500;

  function emptyDocument(): DocumentState {
    return createDocumentState({ uri: "file:///typing.txt", loadId: "load-1", content: "" });
  }

  function typeAtEnd(state: DocumentState, text: string, timestampMs: number): DocumentState {
    const caret = state.text.length;
    const result = applyEdit(state, {
      actorId: HUMAN_ACTOR_ID,
      baseRev: state.rev,
      changes: [{ from: caret, to: caret, insert: text }],
      mode: "rebase",
      selectionAfter: createSelection(caret + text.length, caret + text.length),
      groupable: true,
      timestampMs,
    });
    if (!result.ok) {
      throw new Error(result.message);
    }
    return result.state;
  }

  function undo(state: DocumentState): DocumentState {
    const result = undoActor(state, HUMAN_ACTOR_ID);
    if (!result.ok) {
      throw new Error("Nothing to undo.");
    }
    return result.state;
  }

  it("takes back letters typed one after the other without a pause, and redo returns them", () => {
    let state = emptyDocument();
    state = typeAtEnd(state, "c", 0);
    state = typeAtEnd(state, "a", TYPING_PAUSE_MS);
    state = typeAtEnd(state, "t", 2 * TYPING_PAUSE_MS);

    const undone = undo(state);
    expect(undone.text.toString()).toBe("");
    expect(undoActor(undone, HUMAN_ACTOR_ID).ok).toBe(false);

    const redone = redoActor(undone, HUMAN_ACTOR_ID);
    expect(redone.ok && redone.state.text.toString()).toBe("cat");
  });

  it("starts a new step after a pause", () => {
    let state = emptyDocument();
    state = typeAtEnd(state, "c", 0);
    state = typeAtEnd(state, "a", LONG_PAUSE_MS);

    expect(undo(state).text.toString()).toBe("c");
  });

  it("starts a new step at a line break", () => {
    let state = emptyDocument();
    state = typeAtEnd(state, "c", 0);
    state = typeAtEnd(state, "\n", TYPING_PAUSE_MS);

    expect(undo(state).text.toString()).toBe("c");
  });

  it("starts a new step when the caret moved in between", () => {
    let state = emptyDocument();
    state = typeAtEnd(state, "c", 0);
    state = updateActorSelection(state, HUMAN_ACTOR_ID, createSelection(0, 0));
    state = typeAtEnd(state, "a", TYPING_PAUSE_MS);

    expect(undo(state).text.toString()).toBe("c");
  });

  it("starts a new step after someone else edits", () => {
    let state = emptyDocument();
    state = typeAtEnd(state, "c", 0);
    const agentEdit = applyEdit(state, {
      actorId: AGENT,
      baseRev: state.rev,
      changes: [{ from: 0, to: 0, insert: "X" }],
      mode: "reject-on-overlap",
      timestampMs: TYPING_PAUSE_MS,
    });
    if (!agentEdit.ok) {
      throw new Error(agentEdit.message);
    }
    state = typeAtEnd(agentEdit.state, "a", 2 * TYPING_PAUSE_MS);

    expect(undo(state).text.toString()).toBe("Xc");
  });
});
