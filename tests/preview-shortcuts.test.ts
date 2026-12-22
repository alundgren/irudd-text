import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { describe, expect, it } from "vite-plus/test";
import type { MenuAction } from "../apps/desktop/src/ipc.contract.ts";
import { runShortcutsPressedInPreviews } from "../apps/desktop/src/main/preview-shortcuts.ts";
import { isMouseWheelStep } from "../apps/desktop/src/renderer/strip/strip-gestures.ts";

const MAIN_FRAME = { name: "shell" };
const PREVIEW_FRAME = { name: "preview" };
const PRIMARY = process.platform === "darwin" ? "meta" : "control";

function pressIn(focusedFrame: object, key: string) {
  const actions: MenuAction[] = [];
  const insidePreview: string[] = [];
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: MAIN_FRAME,
    focusedFrame,
    undo: () => insidePreview.push("undo"),
    redo: () => insidePreview.push("redo"),
    selectAll: () => insidePreview.push("selectAll"),
  });
  runShortcutsPressedInPreviews({ webContents } as unknown as BrowserWindow, (action) =>
    actions.push(action),
  );
  let isStopped = false;
  const input = { type: "keyDown", key, control: false, meta: false, shift: false, alt: false };
  webContents.emit(
    "before-input-event",
    { preventDefault: () => (isStopped = true) },
    { ...input, [PRIMARY]: true },
  );
  return { actions, insidePreview, isStopped };
}

describe("shortcuts while a preview has the keyboard", () => {
  it("runs them once and keeps them from the page", () => {
    expect(pressIn(PREVIEW_FRAME, "p")).toEqual({
      actions: ["goToFile"],
      insidePreview: [],
      isStopped: true,
    });
  });

  it.each([
    ["z", "undo"],
    ["y", "redo"],
    ["a", "selectAll"],
  ])("keeps %s inside the page instead of changing the file behind it", (key, done) => {
    expect(pressIn(PREVIEW_FRAME, key)).toEqual({
      actions: [],
      insidePreview: [done],
      isStopped: true,
    });
  });

  it("leaves copying to the page and the window's own keys to the window", () => {
    const untouched = { actions: [], insidePreview: [], isStopped: false };
    expect(pressIn(PREVIEW_FRAME, "c")).toEqual(untouched);
    expect(pressIn(MAIN_FRAME, "p")).toEqual(untouched);
    expect(pressIn(MAIN_FRAME, "z")).toEqual(untouched);
  });
});

describe("telling a mouse wheel from a touchpad", () => {
  const wheel = { deltaMode: 0, deltaX: 0 };

  it("glides for wheel steps and follows the fingers on a touchpad", () => {
    expect(isMouseWheelStep({ ...wheel, deltaY: 100, wheelDeltaY: -120 })).toBe(true);
    expect(isMouseWheelStep({ ...wheel, deltaY: 200, wheelDeltaY: -240 })).toBe(true);
    expect(isMouseWheelStep({ ...wheel, deltaY: 0, deltaX: 80, wheelDeltaX: -240 })).toBe(false);
    expect(isMouseWheelStep({ ...wheel, deltaY: 0, deltaX: 91, wheelDeltaX: -109 })).toBe(false);
  });
});
