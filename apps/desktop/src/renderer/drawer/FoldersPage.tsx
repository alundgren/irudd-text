import { Button } from "@ui-sdk/react/button";
import type { ReactNode } from "react";
import { lastNameIn } from "../shared/file-names.ts";
import { useDesk, useDeskState } from "../app/desk-context.ts";

export function FoldersPage(): ReactNode {
  const desk = useDesk();
  const current = useDeskState((state) => state.folder);
  const folders = useDeskState((state) => state.recentFolders);
  return (
    <>
      <ul className="rows folder-rows">
        {folders.map((folder) => {
          const isCurrent = folder.folderId === current?.folderId;
          return (
            <li key={folder.folderId}>
              <button
                type="button"
                className="key row-key"
                aria-current={isCurrent || undefined}
                onClick={() => {
                  desk.state.patch({ drawerPage: undefined });
                  void desk.openFolder(folder);
                }}
              >
                <b>{lastNameIn(folder.rootPath)}</b>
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
