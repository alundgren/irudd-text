import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuSeparator } from "@ui-sdk/react/menu";
import { useState, type ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import type { TreePlace } from "../file-tree/file-tree-view.ts";
import { parentPathOf, relativePathOf } from "./file-names.ts";

export function FileMenu({
  placeAt,
  children,
}: {
  readonly placeAt: (target: EventTarget) => TreePlace | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const desk = useDesk();
  const rootPath = useDeskState((state) => state.folder?.rootPath ?? "");
  const [clicked, setClicked] = useState<TreePlace>();
  const path = clicked?.path ?? rootPath;
  const folderPath = clicked && !clicked.isFolder ? parentPathOf(clicked.path) : path;
  const ask = (kind: "file" | "folder" | "rename", askedPath: string): void =>
    desk.state.patch({ naming: { kind, path: askedPath } });
  const actions: Readonly<Record<string, () => void>> = {
    newFile: () => ask("file", folderPath),
    newFolder: () => ask("folder", folderPath),
    rename: () => ask("rename", path),
    copyRelativePath: () => desk.copyText(relativePathOf(path, rootPath)),
    copyPath: () => desk.copyText(path),
    delete: () => desk.deleteEntry(path),
  };
  return (
    <Menu onAction={(action) => actions[action]?.()}>
      <MenuContextTrigger
        className="tree-area"
        onContextMenuCapture={(event) => setClicked(placeAt(event.target))}
      >
        {children}
      </MenuContextTrigger>
      <MenuContent className="menu">
        <MenuItem value="newFile">New file…</MenuItem>
        <MenuItem value="newFolder">New folder…</MenuItem>
        <MenuSeparator />
        {clicked && (
          <>
            <MenuItem value="rename">Rename…</MenuItem>
            <MenuItem value="copyRelativePath">Copy relative path</MenuItem>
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
