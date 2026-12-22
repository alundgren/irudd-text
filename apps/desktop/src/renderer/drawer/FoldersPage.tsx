import { Button } from "@ui-sdk/react/button";
import type { ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";

export function FoldersPage(): ReactNode {
  const desk = useDesk();
  const current = useDeskState((state) => state.folder);
  const folders = useDeskState((state) => state.recentFolders);
  return (
    <>
      <ul className="rows">
        {folders.map((folder) => {
          const isCurrent = folder.folderId === current?.folderId;
          return (
            <li key={folder.folderId}>
              <button
                type="button"
                className="folder-row"
                aria-current={isCurrent || undefined}
                onClick={() => {
                  desk.state.patch({ drawerPage: undefined });
                  void desk.openFolder(folder);
                }}
              >
                <b>{folder.rootPath.split(/[\\/]/).at(-1)}</b>
                <span>{folder.rootPath}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <Button className="key" onClick={() => void desk.openFolderDialog()}>
        Open folder
      </Button>
    </>
  );
}
