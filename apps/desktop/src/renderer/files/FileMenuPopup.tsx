import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  createMenuController,
} from "@ui-sdk/react/menu";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import { parentPathOf, relativePathOf } from "../shared/file-names.ts";
import type { TreePlace } from "./file-tree-view.ts";

export type FileMenuAnchor = HTMLElement | { readonly x: number; readonly y: number };

export interface FileMenuOpenRequest {
  readonly clicked: TreePlace | undefined;
  readonly anchor: FileMenuAnchor;
  readonly isKeyboard: boolean;
  readonly event: globalThis.MouseEvent;
}

export function FileMenuPopup({
  request,
  onClose,
}: {
  readonly request: FileMenuOpenRequest;
  readonly onClose: () => void;
}): ReactNode {
  const desk = useDesk();
  const rootPath = useDeskState((state) => state.folder?.rootPath ?? "");
  const [controller] = useState(() => createMenuController<FileMenuOpenRequest>());
  const { clicked } = request;
  const path = clicked?.path ?? rootPath;
  const folderPath = clicked && !clicked.isFolder ? parentPathOf(clicked.path) : path;
  const ask = (kind: "file" | "folder" | "rename", askedPath: string): void =>
    desk.state.patch({ naming: { kind, path: askedPath } });
  const actions: Readonly<Record<string, () => void>> = {
    newFile: () => ask("file", folderPath),
    newFolder: () => ask("folder", folderPath),
    rename: () => ask("rename", path),
    openFolder: () => void desk.openFolderDialog(),
    openFile: () => void desk.openFileDialog(),
    copyRelativePath: () => desk.copyText(relativePathOf(path, rootPath)),
    copyPath: () => desk.copyText(path),
    delete: () => desk.deleteEntry(path),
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
        <MenuItem value="newFile">New file…</MenuItem>
        <MenuItem value="newFolder">New folder…</MenuItem>
        <MenuSeparator />
        {clicked && (
          <>
            <MenuItem value="rename">Rename…</MenuItem>
            <MenuItem value="copyRelativePath">Copy relative path</MenuItem>
          </>
        )}
        {!clicked && (
          <>
            <MenuItem value="openFolder">Open folder…</MenuItem>
            <MenuItem value="openFile">Open file…</MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuItem value="copyPath">Copy full path</MenuItem>
        {clicked && (
          <>
            <MenuSeparator />
            <MenuItem value="delete" className="menu-danger">
              Delete
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}
