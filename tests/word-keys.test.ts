import { describe, expect, it } from "vite-plus/test";
import { RopeText } from "@irudd-text/core";
import { EditorController } from "@irudd-text/editor-view";
import { farKeyFor, type PressedKey } from "../packages/editor-view/src/surface/far-keys.ts";

const TEXT = RopeText.of("const näme = call(a);\n  next");
const NO_KEYS: PressedKey = { key: "", ctrlKey: false, metaKey: false, altKey: false };

function press(isMac: boolean, pressed: Partial<PressedKey>, offset: number): number | undefined {
  return farKeyFor({ ...NO_KEYS, ...pressed }, isMac)?.goesTo(TEXT, offset);
}

function stopsWith(key: string, start: number): readonly number[] {
  const stops: number[] = [];
  let at = press(false, { key, ctrlKey: true }, start)!;
  while (at !== stops.at(-1)) {
    stops.push(at);
    at = press(false, { key, ctrlKey: true }, at)!;
  }
  return stops;
}

describe("moving far with one key", () => {
  it("goes word by word on Windows, across signs and lines", () => {
    expect(stopsWith("ArrowRight", 0)).toEqual([5, 10, 12, 17, 18, 19, 21, 28]);
    expect(stopsWith("ArrowLeft", TEXT.length)).toEqual([24, 19, 18, 17, 13, 11, 6, 0]);
  });

  it("uses Option for words and Command for lines and the whole text on macOS", () => {
    expect(press(true, { key: "ArrowRight", altKey: true }, 0)).toBe(5);
    expect(press(true, { key: "ArrowLeft", metaKey: true }, 26)).toBe(22);
    expect(press(true, { key: "ArrowRight", metaKey: true }, 3)).toBe(21);
    expect(press(true, { key: "ArrowDown", metaKey: true }, 3)).toBe(TEXT.length);
    expect(press(true, { key: "ArrowLeft", ctrlKey: true }, 3)).toBeUndefined();
  });

  it("leaves AltGr alone on Windows", () => {
    expect(press(false, { key: "ArrowLeft", ctrlKey: true, altKey: true }, 5)).toBeUndefined();
  });

  it("deletes a word, or only what is selected", () => {
    const controller = new EditorController({
      uri: "untitled:1",
      content: "one two three",
      rev: 0,
      selection: { anchor: 13, head: 13 },
      readOnly: false,
      sessionPrefix: "t",
      onTextChange: () => undefined,
      onSendEdit: () => undefined,
      onRequestResync: () => undefined,
    });
    controller.deleteTo(8);
    expect(controller.text.toString()).toBe("one two ");
    controller.setSelection({ anchor: 0, head: 3 });
    controller.deleteTo(8);
    expect(controller.text.toString()).toBe(" two ");
  });
});
