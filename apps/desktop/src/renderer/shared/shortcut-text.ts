import { MENU_ACTION_ACCELERATORS, type MenuAction } from "../../ipc.contract.ts";

export const IS_MAC = navigator.platform.startsWith("Mac");

const MAC_KEYS: Readonly<Record<string, string>> = {
  CmdOrCtrl: "⌘",
  Shift: "⇧",
  Enter: "↩",
  Plus: "+",
};
const OTHER_KEYS: Readonly<Record<string, string>> = { CmdOrCtrl: "Ctrl", Plus: "+" };

export function shortcutText(action: MenuAction): string {
  const [accelerator] = MENU_ACTION_ACCELERATORS[action];
  const keys = accelerator.split("+");
  return IS_MAC
    ? keys.map((key) => MAC_KEYS[key] ?? key).join("")
    : keys.map((key) => OTHER_KEYS[key] ?? key).join("+");
}
