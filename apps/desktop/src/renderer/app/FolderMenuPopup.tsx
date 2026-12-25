import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  createMenuController,
} from "@ui-sdk/react/menu";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { lastNameIn } from "../shared/file-names.ts";
import { useDesk, useDeskState } from "./desk-context.ts";

const FOLDERS_IN_MENU = 8;

export interface FolderMenuOpenRequest {
  readonly anchor: HTMLElement;
  readonly isKeyboard: boolean;
  readonly event?: Event | undefined;
}

export function FolderMenuPopup({
  request,
  onClose,
}: {
  readonly request: FolderMenuOpenRequest;
  readonly onClose: () => void;
}): ReactNode {
  const desk = useDesk();
  const folder = useDeskState((state) => state.folder);
  const recentFolders = useDeskState((state) => state.recentFolders);
  const [controller] = useState(() => createMenuController<FolderMenuOpenRequest>());
  const others = recentFolders
    .filter((known) => known.folderId !== folder?.folderId)
    .slice(0, FOLDERS_IN_MENU);

  const runAction = (action: string): void => {
    const chosen = others.find((known) => known.folderId === action);
    if (chosen) {
      void desk.openFolder(chosen);
    } else if (action === "open-folder") {
      void desk.openFolderDialog();
    } else {
      void desk.openFileDialog();
    }
  };

  useLayoutEffect(() => {
    void controller.open({
      anchor: request.anchor,
      payload: request,
      focus: request.isKeyboard ? "first" : "popup",
      event: request.event,
    });
  }, [controller, request]);

  return (
    <Menu
      controller={controller}
      onOpenChangeComplete={(open) => {
        if (!open) {
          onClose();
        }
      }}
      onAction={runAction}
    >
      <MenuContent className="menu">
        {others.map((known) => (
          <MenuItem key={known.folderId} value={known.folderId} title={known.rootPath}>
            {lastNameIn(known.rootPath)}
          </MenuItem>
        ))}
        {others.length > 0 && <MenuSeparator />}
        <MenuItem value="open-folder">Open folder</MenuItem>
        <MenuItem value="open-file">Open file</MenuItem>
      </MenuContent>
    </Menu>
  );
}
