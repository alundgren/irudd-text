import type { DocumentUri } from "@irudd-text/core";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  createMenuController,
} from "@ui-sdk/react/menu";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { useArrangement, useDesk, useStage } from "../app/desk-context.ts";
import { lastNameIn } from "../shared/file-names.ts";
import { MOST_SHOWN, partOf } from "./arrangement.ts";

export type SheetMenuAnchor = HTMLElement | { readonly x: number; readonly y: number };

export interface SheetMenuOpenRequest {
  readonly anchor: SheetMenuAnchor;
  readonly isKeyboard: boolean;
  readonly event: globalThis.MouseEvent;
}

export function SheetMenuPopup({
  uri,
  folderAround,
  request,
  onClose,
}: {
  readonly uri: DocumentUri;
  readonly folderAround: string | undefined;
  readonly request: SheetMenuOpenRequest;
  readonly onClose: () => void;
}): ReactNode {
  const desk = useDesk();
  const isShown = useArrangement(({ shown }) => shown.includes(uri));
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const partAlready = useArrangement((arrangement) => {
    const part = partOf(arrangement, uri);
    const wouldCloseStash = part === "full" || arrangement.shown.length === MOST_SHOWN;
    return isStashOpen && wouldCloseStash ? undefined : part;
  });
  const canCloseOthers = useArrangement(({ sheets }) =>
    sheets.some((other) => other.uri !== uri && desk.isSavedAndLoaded(other.uri)),
  );
  const [controller] = useState(() => createMenuController<SheetMenuOpenRequest>());
  const actions: Readonly<Record<string, () => void>> = {
    folder: () => {
      if (folderAround !== undefined) {
        void desk.openFolderAround(uri, folderAround);
      }
    },
    away: () => desk.putAway(uri),
    full: () => desk.fillWindow(uri),
    left: () => desk.showAt(uri, "left"),
    right: () => desk.showAt(uri, "right"),
    close: () => desk.requestClose(uri),
    others: () => {
      for (const other of desk.arrangement.get().sheets) {
        if (other.uri !== uri && desk.isSavedAndLoaded(other.uri)) {
          desk.requestClose(other.uri);
        }
      }
    },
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
      onAction={(action) => actions[action]?.()}
    >
      <MenuContent className="menu" sideOffset={0}>
        {folderAround !== undefined && (
          <>
            <MenuItem
              value="folder"
              className="menu-folder"
            >{`Open ${lastNameIn(folderAround)}`}</MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuItem value="full" disabled={partAlready === "full"}>
          Fill the window
        </MenuItem>
        <MenuItem value="left" disabled={partAlready === "left"}>
          Show on the left
        </MenuItem>
        <MenuItem value="right" disabled={partAlready === "right"}>
          Show on the right
        </MenuItem>
        <MenuSeparator />
        {isShown && (
          <>
            <MenuItem value="away">Put in the stash</MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuItem value="close">Close</MenuItem>
        <MenuItem value="others" disabled={!canCloseOthers}>
          Close the other saved files
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
