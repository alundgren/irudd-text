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
  const webContents = Object.assign(new EventEmitter(), { mainFrame: MAIN_FRAME, focusedFrame });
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
  return { actions, isStopped };
}

describe("shortcuts while a preview has the keyboard", () => {
  it("runs them once and keeps them from the page", () => {
    expect(pressIn(PREVIEW_FRAME, "p")).toEqual({ actions: ["goToFile"], isStopped: true });
  });

  it("leaves copying to the page and the window's own keys to the window", () => {
    expect(pressIn(PREVIEW_FRAME, "c")).toEqual({ actions: [], isStopped: false });
    expect(pressIn(PREVIEW_FRAME, "a")).toEqual({ actions: [], isStopped: false });
    expect(pressIn(MAIN_FRAME, "p")).toEqual({ actions: [], isStopped: false });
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
