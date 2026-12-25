import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { SHOW_ANYWAY_AFTER_MS, openFilledOnceDrawn } from "../apps/desktop/src/main/show-window.ts";

function hiddenWindow() {
  const seen = { isFilled: false, isOpen: false, opacity: 1, wasSeenUnfinished: false };
  let isDestroyed = false;
  const look = (): void => {
    seen.wasSeenUnfinished ||= seen.isOpen && seen.opacity > 0 && !seen.isFilled;
  };
  return {
    seen,
    close: () => {
      isDestroyed = true;
    },
    isDestroyed: () => isDestroyed,
    setOpacity: (opacity: number) => {
      seen.opacity = opacity;
      look();
    },
    maximize: () => {
      seen.isFilled = true;
      look();
    },
    show: () => {
      seen.isOpen = true;
      look();
    },
  };
}

describe("opening the window", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fills the screen unseen, and is seen once the page is drawn", () => {
    const win = hiddenWindow();
    const pageIsDrawn = openFilledOnceDrawn(win);
    vi.advanceTimersByTime(SHOW_ANYWAY_AFTER_MS - 1);
    expect(win.seen).toMatchObject({ isFilled: true, isOpen: true, opacity: 0 });

    pageIsDrawn();
    expect(win.seen).toMatchObject({ opacity: 1, wasSeenUnfinished: false });
  });

  it("is seen anyway when the page never says it is drawn", () => {
    const win = hiddenWindow();
    openFilledOnceDrawn(win);
    vi.advanceTimersByTime(SHOW_ANYWAY_AFTER_MS);
    expect(win.seen.opacity).toBe(1);
  });

  it("leaves a window alone that was closed first", () => {
    const win = hiddenWindow();
    openFilledOnceDrawn(win);
    win.close();
    vi.advanceTimersByTime(SHOW_ANYWAY_AFTER_MS);
    expect(win.seen.opacity).toBe(0);
  });
});
