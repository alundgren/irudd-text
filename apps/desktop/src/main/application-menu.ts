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
        menuCommand("Open File...", "open"),
        menuCommand("Open Folder...", "openFolder"),
        menuCommand("Go to File...", "goToFile"),
        { type: "separator" },
        menuCommand("Save", "save"),
        menuCommand("Close", "close"),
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
        { type: "separator" },
        menuCommand("Find", "find"),
        menuCommand("Find in Folder", "findInFolder"),
        { type: "separator" },
        menuCommand("Mark Selection", "markSelection"),
        menuCommand("Send Marks", "sendMarks"),
      ],
    },
    {
      label: "View",
      submenu: [
        menuCommand("Files", "toggleFiles"),
        menuCommand("Drawer", "toggleDrawer"),
        { type: "separator" },
        menuCommand("Stash", "stash"),
        menuCommand("Back to the Files", "backToFiles"),
        menuCommand("Keep in the Stash", "keepInStash"),
        menuCommand("Put Away", "putAway"),
        { type: "separator" },
        menuCommand("Close-up", "closeUp"),
        menuCommand("Zoom In", "zoomIn"),
        menuCommand("Zoom Out", "zoomOut"),
        { type: "separator" },
        menuCommand("File Before This One", "previousFile"),
        menuCommand("Next in the Stash", "nextInStash"),
        menuCommand("Previous in the Stash", "previousInStash"),
      ],
    },
  ];
}
