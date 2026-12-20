import { Menu, type MenuItemConstructorOptions } from "electron";
import type { MenuAction } from "./ipc-contract.ts";

export function installApplicationMenu(onAction: (action: MenuAction) => void): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    {
      label: "File",
      submenu: [
        { label: "New", accelerator: "CmdOrCtrl+N", click: () => onAction("new") },
        { label: "Open...", accelerator: "CmdOrCtrl+O", click: () => onAction("open") },
        { label: "Save", accelerator: "CmdOrCtrl+S", click: () => onAction("save") },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { label: "Undo", accelerator: "CmdOrCtrl+Z", click: () => onAction("undo") },
        { label: "Redo", accelerator: "CmdOrCtrl+Shift+Z", click: () => onAction("redo") },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        {
          label: "Select All",
          accelerator: "CmdOrCtrl+A",
          click: () => onAction("selectAll"),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
