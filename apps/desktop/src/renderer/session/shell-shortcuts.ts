import { MENU_ACTION_ACCELERATORS, type MenuAction } from "../../ipc.contract.ts";

const PRIMARY_MODIFIER_TOKEN = "CmdOrCtrl";
const SHIFT_MODIFIER_TOKEN = "Shift";
const ACCELERATOR_SEPARATOR = "+";
const PLUS_KEY_TOKEN = "plus";

export type ShortcutPlatform = "mac" | "other";

export interface KeyChord {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

interface ParsedShortcut {
  readonly action: MenuAction;
  readonly key: string;
  readonly needsShift: boolean;
}

function parseAccelerator(action: MenuAction, accelerator: string): ParsedShortcut {
  const tokens = accelerator.split(ACCELERATOR_SEPARATOR);
  const key = tokens.at(-1);
  if (key === undefined || !tokens.includes(PRIMARY_MODIFIER_TOKEN)) {
    throw new Error(`Unsupported shortcut "${accelerator}" for menu action "${action}".`);
  }
  const pressedKey = key.toLowerCase();
  return {
    action,
    key: pressedKey === PLUS_KEY_TOKEN ? ACCELERATOR_SEPARATOR : pressedKey,
    needsShift: tokens.includes(SHIFT_MODIFIER_TOKEN),
  };
}

const SHELL_SHORTCUTS: readonly ParsedShortcut[] = Object.entries(MENU_ACTION_ACCELERATORS).flatMap(
  ([action, accelerators]) =>
    accelerators.map((accelerator) => parseAccelerator(action as MenuAction, accelerator)),
);

function holdsOnlyPrimaryModifier(chord: KeyChord, platform: ShortcutPlatform): boolean {
  if (chord.altKey) {
    return false;
  }
  return platform === "mac" ? chord.metaKey && !chord.ctrlKey : chord.ctrlKey && !chord.metaKey;
}

export function menuActionForKeyChord(
  chord: KeyChord,
  platform: ShortcutPlatform,
): MenuAction | undefined {
  if (!holdsOnlyPrimaryModifier(chord, platform)) {
    return undefined;
  }
  const pressedKey = chord.key.toLowerCase();
  return SHELL_SHORTCUTS.find(
    (shortcut) => shortcut.key === pressedKey && shortcut.needsShift === chord.shiftKey,
  )?.action;
}
