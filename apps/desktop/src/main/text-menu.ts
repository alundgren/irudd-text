import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { MenuAction } from "../ipc.contract.ts";

export interface ClickedText {
  readonly isEditable: boolean;
  readonly selectionText: string;
  readonly isInField: boolean;
  readonly canMark: boolean;
}

export function buildTextMenuTemplate(
  { isEditable, selectionText, isInField, canMark }: ClickedText,
  onAction: (action: MenuAction) => void,
): MenuItemConstructorOptions[] {
  if (!isEditable) {
    return selectionText.length > 0 ? [{ role: "copy" }] : [];
  }
  const editing: MenuItemConstructorOptions[] = [
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
  ];
  if (isInField) {
    return [...editing, { type: "separator" }, { role: "selectAll" }];
  }
  return [
    ...editing,
    { type: "separator" },
    { label: "Select All", click: () => onAction("selectAll") },
    ...(canMark
      ? [
          { type: "separator" as const },
          { label: "Mark This for the Agent", click: () => onAction("markSelection") },
        ]
      : []),
  ];
}

export function installTextMenu(
  window: BrowserWindow,
  canMark: () => boolean,
  onAction: (action: MenuAction) => void,
): void {
  window.webContents.on("context-menu", (_event, params) => {
    const template = buildTextMenuTemplate(
      {
        isEditable: params.isEditable,
        selectionText: params.selectionText,
        isInField: params.formControlType !== "none",
        canMark: canMark(),
      },
      onAction,
    );
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window });
    }
  });
}
