import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { AuthorityEvent } from "@irudd-text/authority";
import type { MenuAction } from "../ipc.contract.ts";

export interface ClickedText {
  readonly isEditable: boolean;
  readonly selectionText: string;
  readonly isInField: boolean;
  readonly isAgentConnected: boolean;
}

export function buildTextMenuTemplate(
  { isEditable, selectionText, isInField, isAgentConnected }: ClickedText,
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
  const marking: MenuItemConstructorOptions[] = [
    { type: "separator" },
    { label: "Mark This for the Agent", click: () => onAction("markSelection") },
  ];
  return [
    ...editing,
    { type: "separator" },
    { label: "Select All", click: () => onAction("selectAll") },
    ...(isAgentConnected ? marking : []),
  ];
}

export class TextMenu {
  private readonly onAction: (action: MenuAction) => void;
  private isAgentConnected = false;

  constructor(onAction: (action: MenuAction) => void) {
    this.onAction = onAction;
  }

  follow(event: AuthorityEvent): void {
    if (event.kind === "agent_presence") {
      this.isAgentConnected = event.presence.agents.length > 0;
    }
  }

  install(window: BrowserWindow): void {
    window.webContents.on("context-menu", (_event, params) => {
      const template = buildTextMenuTemplate(
        {
          isEditable: params.isEditable,
          selectionText: params.selectionText,
          isInField: params.formControlType !== "none",
          isAgentConnected: this.isAgentConnected,
        },
        this.onAction,
      );
      if (template.length > 0) {
        Menu.buildFromTemplate(template).popup({ window });
      }
    });
  }
}
