import { describe, expect, it } from "vite-plus/test";
import { StringText, createSelection, type OutboundLocalEdit } from "../packages/core/src/index.ts";
import {
  EditorController,
  computeEditWindow,
  computeVisibleLineRange,
  shouldRecenterWindow,
  toDocumentOffset,
  toWindowOffset,
} from "../packages/editor-view/src/index.ts";

describe("windowed EditContext and viewport virtualization math", () => {
  it("keeps the EditContext window bounded around the caret on a 50,000-line document", () => {
    const content = Array.from({ length: 50_000 }, (_, index) => `row-${index + 1}-payload`).join(
      "\n",
    );
    const text = StringText.of(content);
    const caretLine = text.line(25_000);
    const selection = createSelection(caretLine.from + 3, caretLine.from + 3);

    const window = computeEditWindow(text, selection, 30);
    expect(window.startLine).toBe(24_970);
    expect(window.endLine).toBe(25_030);
    expect(window.text.length).toBeLessThan(2_000);
    expect(toDocumentOffset(toWindowOffset(selection.head, window), window)).toBe(selection.head);
    expect(shouldRecenterWindow(text, selection, window)).toBe(false);

    const farLine = text.line(25_028);
    expect(shouldRecenterWindow(text, createSelection(farLine.from), window)).toBe(true);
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
    expect(range.lastVisibleLine).toBe(131);
    expect(range.renderStartLine).toBe(93);
    expect(range.renderEndLine).toBe(139);
  });
});

describe("EditorController IME queueing and surrogate-safe editing", () => {
  it("queues remote commits during IME composition and flushes on compositionend", () => {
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
    expect(controller.text.toString()).toBe("alpha\nbeta\n");

    controller.applyLocalReplace(6, 6, "日本語");
    expect(controller.text.toString()).toBe("alpha\n日本語beta\n");

    const flushed = controller.endComposition();
    expect(flushed).toBe(true);
    expect(resyncCount).toBe(0);
    expect(controller.text.toString()).toBe("PREFIX\nalpha\n日本語beta\n");
    expect(outbound.length).toBe(1);
  });

  it("deletes full surrogate pairs cleanly with Backspace and Delete", () => {
    const controller = new EditorController({
      uri: "file:///workspace/emoji.txt",
      content: "a😀b",
      rev: 0,
      selection: createSelection(3, 3),
      sessionPrefix: "win-emoji",
      onSendEdit: () => undefined,
      onRequestResync: () => undefined,
    });

    controller.deleteBackward();
    expect(controller.text.toString()).toBe("ab");
    expect(controller.selection).toEqual({ anchor: 1, head: 1 });

    controller.setSelection(createSelection(0, 0));
    controller.replaceSelection("🚀");
    expect(controller.text.toString()).toBe("🚀ab");
    controller.setSelection(createSelection(0, 0));
    controller.deleteForward();
    expect(controller.text.toString()).toBe("ab");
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
