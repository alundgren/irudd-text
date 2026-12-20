import type { MenuItemConstructorOptions } from "electron";
import { MENU_ACTION_ACCELERATORS, type MenuAction } from "../ipc.contract.ts";

const MACOS_PLATFORM = "darwin";

export function buildApplicationMenuTemplate(
  onAction: (action: MenuAction) => void,
  platform: string = process.platform,
): MenuItemConstructorOptions[] {
  const menuCommand = (label: string, action: MenuAction): MenuItemConstructorOptions => ({
    label,
    accelerator: MENU_ACTION_ACCELERATORS[action][0],
    registerAccelerator: platform === MACOS_PLATFORM,
    click: (_menuItem, _window, event) => {
      const keystrokeIsHandledByRenderer = event.triggeredByAccelerator === true;
      if (!keystrokeIsHandledByRenderer) {
        onAction(action);
      }
    },
  });

  return [
    ...(platform === MACOS_PLATFORM ? [{ role: "appMenu" as const }] : []),
    {
      label: "File",
      submenu: [
        menuCommand("New", "new"),
        menuCommand("Open...", "open"),
        menuCommand("Save", "save"),
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        menuCommand("Undo", "undo"),
        menuCommand("Redo", "redo"),
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        menuCommand("Select All", "selectAll"),
      ],
    },
  ];
}
