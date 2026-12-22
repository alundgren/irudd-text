import { describe, expect, it } from "vite-plus/test";
import type { MenuAction } from "../apps/desktop/src/ipc.contract.ts";
import { buildApplicationMenuTemplate } from "../apps/desktop/src/main/application-menu.ts";
import { buildTextMenuTemplate, type ClickedText } from "../apps/desktop/src/main/text-menu.ts";
import {
  menuActionForKeyChord,
  type KeyChord,
} from "../apps/desktop/src/renderer/session/shell-shortcuts.ts";

function chord(key: string, modifiers: Partial<Omit<KeyChord, "key">> = {}): KeyChord {
  return { key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...modifiers };
}

describe("keyboard shortcuts handled by the renderer", () => {
  it("maps Control chords to actions on Windows", () => {
    const control = { ctrlKey: true };

    expect(menuActionForKeyChord(chord("n", control), "other")).toBe("new");
    expect(menuActionForKeyChord(chord("o", control), "other")).toBe("open");
    expect(menuActionForKeyChord(chord("s", control), "other")).toBe("save");
    expect(menuActionForKeyChord(chord("z", control), "other")).toBe("undo");
    expect(menuActionForKeyChord(chord("a", control), "other")).toBe("selectAll");
  });

  it("accepts both Control+Shift+Z and Control+Y for redo", () => {
    expect(menuActionForKeyChord(chord("Z", { ctrlKey: true, shiftKey: true }), "other")).toBe(
      "redo",
    );
    expect(menuActionForKeyChord(chord("y", { ctrlKey: true }), "other")).toBe("redo");
  });

  it("uses Command on macOS and ignores Control there", () => {
    expect(menuActionForKeyChord(chord("s", { metaKey: true }), "mac")).toBe("save");
    expect(menuActionForKeyChord(chord("Z", { metaKey: true, shiftKey: true }), "mac")).toBe(
      "redo",
    );
    expect(menuActionForKeyChord(chord("s", { ctrlKey: true }), "mac")).toBeUndefined();
    expect(menuActionForKeyChord(chord("s", { metaKey: true }), "other")).toBeUndefined();
  });

  it("leaves AltGr characters alone, which Windows reports as Control+Alt", () => {
    const altGr = { ctrlKey: true, altKey: true };

    expect(menuActionForKeyChord(chord("s", altGr), "other")).toBeUndefined();
    expect(menuActionForKeyChord(chord("a", altGr), "other")).toBeUndefined();
    expect(menuActionForKeyChord(chord("z", altGr), "other")).toBeUndefined();
  });

  it("ignores plain typing and unknown chords", () => {
    expect(menuActionForKeyChord(chord("s"), "other")).toBeUndefined();
    expect(menuActionForKeyChord(chord("s", { ctrlKey: true, shiftKey: true }), "other")).toBe(
      undefined,
    );
    expect(menuActionForKeyChord(chord("q", { ctrlKey: true }), "other")).toBeUndefined();
  });
});

describe("application menu commands", () => {
  type MenuClick = (
    menuItem: undefined,
    window: undefined,
    event: { readonly triggeredByAccelerator?: boolean },
  ) => void;

  function menuCommand(label: string, platform: string, actions: MenuAction[] = []) {
    const command = buildApplicationMenuTemplate((action) => actions.push(action), platform)
      .flatMap((menu) => (Array.isArray(menu.submenu) ? menu.submenu : []))
      .find((item) => item.label === label);
    if (!command) {
      throw new Error(`No menu command labelled "${label}".`);
    }
    return {
      command,
      click: (event: { readonly triggeredByAccelerator?: boolean }) => {
        (command.click as unknown as MenuClick)(undefined, undefined, event);
      },
    };
  }

  it("runs the action when the menu item is clicked with the mouse", () => {
    const actions: MenuAction[] = [];

    menuCommand("Save", "darwin", actions).click({});

    expect(actions).toEqual(["save"]);
  });

  it("does nothing when a keystroke triggered it, because the renderer already handled that key", () => {
    const actions: MenuAction[] = [];

    menuCommand("Undo", "darwin", actions).click({ triggeredByAccelerator: true });

    expect(actions).toEqual([]);
  });

  it("shows the shortcut on Windows without registering a second keyboard handler", () => {
    const { command } = menuCommand("Redo", "win32");

    expect(command.accelerator).toBe("CmdOrCtrl+Shift+Z");
    expect(command.registerAccelerator).toBe(false);
  });

  it("keeps the shortcut registered on macOS, where that is the only way to show it in the menu", () => {
    const { command } = menuCommand("Redo", "darwin");

    expect(command.accelerator).toBe("CmdOrCtrl+Shift+Z");
    expect(command.registerAccelerator).toBe(true);
  });
});

describe("the menu on a right-click", () => {
  const inText: ClickedText = {
    isEditable: true,
    selectionText: "",
    isInField: false,
    isAgentConnected: true,
  };

  function labelsFor(clicked: Partial<ClickedText>, onAction: (action: MenuAction) => void) {
    return buildTextMenuTemplate({ ...inText, ...clicked }, onAction)
      .filter((item) => item.type !== "separator")
      .map((item) => item.label ?? item.role);
  }

  it("offers marking only while an agent is connected", () => {
    const ignore = (): void => undefined;

    expect(labelsFor({}, ignore)).toContain("Mark This for the Agent");
    expect(labelsFor({ isAgentConnected: false }, ignore)).toEqual([
      "cut",
      "copy",
      "paste",
      "Select All",
    ]);
  });

  it("offers only copying on text that cannot be edited, and nothing on nothing", () => {
    const ignore = (): void => undefined;

    expect(labelsFor({ isEditable: false, selectionText: "word" }, ignore)).toEqual(["copy"]);
    expect(labelsFor({ isEditable: false }, ignore)).toEqual([]);
  });

  it("keeps to the field in a message or a search", () => {
    expect(labelsFor({ isInField: true }, () => undefined)).toEqual([
      "cut",
      "copy",
      "paste",
      "selectAll",
    ]);
  });
});
