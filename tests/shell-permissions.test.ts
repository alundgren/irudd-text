import { describe, expect, it } from "vite-plus/test";
import { isAllowedInWindow } from "../apps/desktop/src/main/shell-permissions.ts";

const SHELL_URL = "file:///app/index.html";
const FROM_SHELL = { requestingUrl: SHELL_URL, isMainFrame: true };

describe("what the window may ask the browser for", () => {
  it("lets the app itself copy text and nothing else", () => {
    const copy = "clipboard-sanitized-write";
    expect(isAllowedInWindow(copy, FROM_SHELL, SHELL_URL)).toBe(true);
    expect(isAllowedInWindow("clipboard-read", FROM_SHELL, SHELL_URL)).toBe(false);
    expect(isAllowedInWindow("media", FROM_SHELL, SHELL_URL)).toBe(false);
    expect(isAllowedInWindow(copy, { ...FROM_SHELL, isMainFrame: false }, SHELL_URL)).toBe(false);
    expect(
      isAllowedInWindow(copy, { ...FROM_SHELL, requestingUrl: "irudd-preview://x/" }, SHELL_URL),
    ).toBe(false);
  });
});
