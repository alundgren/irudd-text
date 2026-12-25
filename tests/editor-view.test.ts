import { describe, expect, it } from "vite-plus/test";
import { RopeText, createSelection, type OutboundLocalEdit } from "../packages/core/src/index.ts";
import {
  EditorController,
  computeEditWindow,
  computeRevealScrollLeft,
  computeVisibleLineRange,
  selectionFitsInWindow,
  shouldRecenterWindow,
  toDocumentOffset,
  toWindowOffset,
} from "../packages/editor-view/src/index.ts";

describe("windowed EditContext and viewport virtualization math", () => {
  it("keeps the EditContext window bounded around selection.head even after Select All on 50k lines", () => {
    const content = Array.from({ length: 50_000 }, (_, index) => `row-${index + 1}-payload`).join(
      "\n",
    );
    const text = RopeText.of(content);
    const caretLine = text.line(25_000);
    const selection = createSelection(caretLine.from + 3, caretLine.from + 3);

    const window = computeEditWindow(text, selection, 30);
    expect(window.startLine).toBe(24_970);
    expect(window.endLine).toBe(25_030);
    expect(window.text.length).toBeLessThan(2_000);
    expect(toDocumentOffset(toWindowOffset(selection.head, window), window)).toBe(selection.head);
    expect(shouldRecenterWindow(text, selection, window)).toBe(false);

    const selectAll = createSelection(0, text.length);
    const selectAllWindow = computeEditWindow(text, selectAll, 30);
    expect(selectAllWindow.text.length).toBeLessThan(2_000);
    expect(selectionFitsInWindow(selectAll, selectAllWindow)).toBe(false);

    const farLine = text.line(25_028);
    expect(shouldRecenterWindow(text, createSelection(farLine.from), window)).toBe(true);

    const twentyLineSelection = createSelection(text.line(10).from, text.line(30).to);
    const twentyLineWindow = computeEditWindow(text, twentyLineSelection);
    expect(selectionFitsInWindow(twentyLineSelection, twentyLineWindow)).toBe(true);
  });

  it("computes bounded visible and overscan line ranges", () => {
    const range = computeVisibleLineRange({
      scrollTop: 2_000,
      viewportHeight: 600,
      lineHeight: 20,
      totalLines: 50_000,
      overscanLines: 8,
    });
    expect(range.firstVisibleLine).toBe(101);
    expect(range.lastVisibleLine).toBe(130);
    expect(range.renderStartLine).toBe(93);
    expect(range.renderEndLine).toBe(138);
  });
});

describe("sideways caret following on long unwrapped lines", () => {
  const viewportWidth = 800;
  const lineTextStartX = 42;

  it("leaves the scroll position alone while the caret is comfortably in view", () => {
    expect(
      computeRevealScrollLeft({ caretX: 400, lineTextStartX, scrollLeft: 0, viewportWidth }),
    ).toBe(0);
    expect(
      computeRevealScrollLeft({ caretX: 1_400, lineTextStartX, scrollLeft: 1_000, viewportWidth }),
    ).toBe(1_000);
  });

  it("scrolls right just far enough to keep a margin after the caret", () => {
    expect(
      computeRevealScrollLeft({ caretX: 3_000, lineTextStartX, scrollLeft: 0, viewportWidth }),
    ).toBe(2_248);
  });

  it("scrolls left to keep a margin before the caret", () => {
    expect(
      computeRevealScrollLeft({ caretX: 1_000, lineTextStartX, scrollLeft: 2_248, viewportWidth }),
    ).toBe(952);
  });

  it("returns to the far left, showing line numbers, when the caret is near the line start", () => {
    expect(
      computeRevealScrollLeft({ caretX: 42, lineTextStartX, scrollLeft: 2_248, viewportWidth }),
    ).toBe(0);
    expect(
      computeRevealScrollLeft({ caretX: 80, lineTextStartX, scrollLeft: 2_248, viewportWidth }),
    ).toBe(0);
  });
});

describe("EditorController IME gating, settlement, and surrogate safety", () => {
  it("holds local IME preview edits and remote commits until compositionend", () => {
    const outbound: OutboundLocalEdit[] = [];
    let resyncCount = 0;
    const controller = new EditorController({
      uri: "file:///workspace/ime.txt",
      content: "alpha\nbeta\n",
      rev: 0,
      selection: createSelection(6, 6),
      sessionPrefix: "win-test",
      onSendEdit: (edit) => outbound.push(edit),
      onRequestResync: () => {
        resyncCount++;
      },
    });

    controller.beginComposition();
    const appliedImmediately = controller.receiveAuthorityCommit({
      rev: 1,
      changes: [{ from: 0, to: 0, insert: "PREFIX\n" }],
    });
    expect(appliedImmediately).toBe(false);
    expect(controller.queuedRemoteCount).toBe(1);

    controller.applyLocalReplace(6, 6, "日");
    controller.applyLocalReplace(6, 7, "日本語");
    expect(outbound.length).toBe(0);
    expect(controller.text.toString()).toBe("alpha\n日本語beta\n");

    const flushed = controller.endComposition();
    expect(flushed).toBe(true);
    expect(resyncCount).toBe(0);
    expect(controller.text.toString()).toBe("PREFIX\nalpha\n日本語beta\n");
    expect(outbound.length).toBe(1);
    expect(outbound[0]!.changes).toEqual([{ from: 13, to: 13, insert: "日本語" }]);
  });

  it("keeps commits that arrive after a resync while an IME composition is open", () => {
    const controller = new EditorController({
      uri: "file:///workspace/ime-resync.txt",
      content: "alpha\n",
      rev: 0,
      selection: createSelection(0, 0),
      sessionPrefix: "win-test",
      onSendEdit: () => undefined,
      onRequestResync: () => undefined,
    });

    controller.beginComposition();
    controller.receiveAuthorityCommit({ rev: 1, changes: [{ from: 0, to: 0, insert: "one " }] });
    controller.resync("one alpha\n", 1);
    controller.receiveAuthorityCommit({ rev: 2, changes: [{ from: 0, to: 0, insert: "two " }] });
    controller.endComposition();

    expect(controller.text.toString()).toBe("two one alpha\n");
    expect(controller.rev).toBe(2);
    expect(controller.queuedRemoteCount).toBe(0);
  });

  it("flushes plain IME composition without queued remote edits on compositionend", () => {
    const outbound: OutboundLocalEdit[] = [];
    const controller = new EditorController({
      uri: "file:///workspace/ime-plain.txt",
      content: "hello",
      rev: 0,
      selection: createSelection(5, 5),
      sessionPrefix: "win-plain",
      onSendEdit: (edit) => outbound.push(edit),
      onRequestResync: () => undefined,
    });

    controller.beginComposition();
    controller.applyLocalReplace(5, 5, "漢");
    expect(outbound.length).toBe(0);
    controller.endComposition();
    expect(outbound.length).toBe(1);
  });

  it("resolves whenSettled only after in-flight and buffered edits are acknowledged", async () => {
    const outbound: OutboundLocalEdit[] = [];
    const controller = new EditorController({
      uri: "file:///workspace/settle.txt",
      content: "",
      rev: 0,
      sessionPrefix: "win-settle",
      onSendEdit: (edit) => outbound.push(edit),
      onRequestResync: () => undefined,
    });

    controller.replaceSelection("a");
    controller.replaceSelection("b");
    expect(outbound.length).toBe(1);

    let settled = false;
    const waitPromise = controller.whenSettled().then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);

    controller.receiveAuthorityCommit({
      rev: 1,
      clientEditId: outbound[0]!.clientEditId,
      changes: outbound[0]!.changes,
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(outbound.length).toBe(2);

    controller.receiveAuthorityCommit({
      rev: 2,
      clientEditId: outbound[1]!.clientEditId,
      changes: outbound[1]!.changes,
    });
    await waitPromise;
    expect(settled).toBe(true);
  });

  it("never lands inside a surrogate pair during vertical movement or deletion", () => {
    const controller = new EditorController({
      uri: "file:///workspace/emoji.txt",
      content: "abc\n😀z",
      rev: 0,
      selection: createSelection(1, 1),
      sessionPrefix: "win-emoji",
      onSendEdit: () => undefined,
      onRequestResync: () => undefined,
    });

    controller.moveCaretVertical(1, false);
    expect(controller.selection).toEqual({ anchor: 4, head: 4 });

    controller.setSelection(createSelection(6, 6));
    controller.deleteBackward();
    expect(controller.text.toString()).toBe("abc\nz");
    expect(controller.selection).toEqual({ anchor: 4, head: 4 });
  });

  it("requests resync when an authority commit skips a revision", () => {
    let resyncCalls = 0;
    const controller = new EditorController({
      uri: "file:///workspace/gap.txt",
      content: "hello",
      rev: 1,
      sessionPrefix: "win-gap",
      onSendEdit: () => undefined,
      onRequestResync: () => {
        resyncCalls++;
      },
    });

    controller.receiveAuthorityCommit({
      rev: 3,
      changes: [{ from: 5, to: 5, insert: "!" }],
    });
    expect(resyncCalls).toBe(1);
  });
});

describe("EditorController ordered actions", () => {
  it("holds ordered actions until composition ends and drops unstarted actions on resync", async () => {
    const outbound: OutboundLocalEdit[] = [];
    const ran: string[] = [];
    const controller = new EditorController({
      uri: "file:///workspace/barrier.txt",
      content: "",
      rev: 0,
      sessionPrefix: "win-barrier",
      onSendEdit: (edit) => outbound.push(edit),
      onRequestResync: () => undefined,
    });

    controller.beginComposition();
    controller.replaceSelection("a");
    const firstAction = controller.enqueueOrderedAction(async () => {
      ran.push("first");
    });
    controller.replaceSelection("b");
    expect(outbound.length).toBe(0);
    expect(ran).toEqual([]);

    controller.endComposition();
    expect(outbound.length).toBe(1);
    expect(outbound[0]!.changes).toEqual([{ from: 0, to: 0, insert: "a" }]);
    expect(ran).toEqual([]);

    controller.resync("server", 5);
    await firstAction;
    await controller.whenSettled();
    expect(ran).toEqual([]);
    expect(controller.hasPendingEdits).toBe(false);
    expect(controller.text.toString()).toBe("server");
  });

  it("ends active composition when EditContextBinding is destroyed", async () => {
    const { EditContextBinding } =
      await import("../packages/editor-view/src/surface/edit-context.ts");
    const controller = new EditorController({
      uri: "file:///workspace/ime.txt",
      content: "hello",
      rev: 0,
      sessionPrefix: "win-ime",
      onSendEdit: () => undefined,
      onRequestResync: () => undefined,
    });
    const host = {} as HTMLElement;
    let cleared = false;
    const binding = new EditContextBinding({
      host,
      controller,
      renderer: {} as never,
      defaultLineHeight: 20,
      onCompositionChange: (range) => {
        if (range === undefined) {
          cleared = true;
        }
      },
      onSyncNeeded: () => undefined,
    });
    controller.beginComposition();
    controller.receiveAuthorityCommit({
      rev: 1,
      changes: [{ from: 5, to: 5, insert: "!" }],
    });
    expect(controller.isComposing).toBe(true);
    expect(controller.text.toString()).toBe("hello");

    binding.destroy();

    expect(controller.isComposing).toBe(false);
    expect(cleared).toBe(true);
    expect(controller.text.toString()).toBe("hello!");
  });

  it("replaces an out-of-window multi-line selection completely on EditContext textupdate", async () => {
    const { EditContextBinding } =
      await import("../packages/editor-view/src/surface/edit-context.ts");
    const lines = Array.from({ length: 300 }, (_, index) => `line-${index + 1}`);
    const content = lines.join("\n");
    class FakeEditContext extends EventTarget {
      text: string;
      selectionStart: number;
      selectionEnd: number;
      constructor(init?: { text?: string; selectionStart?: number; selectionEnd?: number }) {
        super();
        this.text = init?.text ?? "";
        this.selectionStart = init?.selectionStart ?? 0;
        this.selectionEnd = init?.selectionEnd ?? 0;
      }
      updateText(start: number, end: number, text: string): void {
        this.text = this.text.slice(0, start) + text + this.text.slice(end);
      }
      updateSelection(start: number, end: number): void {
        this.selectionStart = start;
        this.selectionEnd = end;
      }
      updateControlBounds(): void {}
      updateSelectionBounds(): void {}
      updateCharacterBounds(): void {}
    }
    const previousEditContext = (globalThis as { EditContext?: unknown }).EditContext;
    const previousDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { EditContext?: unknown }).EditContext = FakeEditContext;
    (globalThis as { document?: unknown }).document = { activeElement: null };
    try {
      const controller = new EditorController({
        uri: "file:///workspace/huge-select.txt",
        content,
        rev: 0,
        selection: createSelection(0, content.length),
        sessionPrefix: "win-huge",
        onSendEdit: () => undefined,
        onRequestResync: () => undefined,
      });
      const host = {
        getBoundingClientRect: () =>
          ({
            x: 0,
            y: 0,
            width: 500,
            height: 300,
            left: 0,
            top: 0,
            right: 500,
            bottom: 300,
          }) as DOMRect,
      } as unknown as HTMLElement & { editContext?: FakeEditContext | null };
      const binding = new EditContextBinding({
        host,
        controller,
        renderer: {
          ensureOffsetVisible: () => undefined,
          measureCaretClientRect: () => undefined,
          measureOffsetRect: () => undefined,
        } as never,
        defaultLineHeight: 20,
        onCompositionChange: () => undefined,
        onSyncNeeded: () => undefined,
      });
      const ec = host.editContext!;
      ec.dispatchEvent(new Event("compositionstart"));
      const updateEvent = Object.assign(new Event("textupdate"), {
        updateRangeStart: ec.selectionStart,
        updateRangeEnd: ec.selectionEnd,
        text: "é",
        selectionStart: ec.selectionStart + 1,
        selectionEnd: ec.selectionStart + 1,
      });
      ec.dispatchEvent(updateEvent);
      ec.dispatchEvent(new Event("compositionend"));

      expect(controller.text.toString()).toBe("é");
      expect(controller.selection).toEqual({ anchor: 1, head: 1 });
      binding.destroy();
    } finally {
      (globalThis as { EditContext?: unknown }).EditContext = previousEditContext;
      (globalThis as { document?: unknown }).document = previousDocument;
    }
  });
});
