import { Button } from "@ui-sdk/react/button";
import { useRef, type ReactNode } from "react";
import { useDesk, useDeskState, useStage } from "../app/desk-context.ts";
import { LazyFileTree } from "../app/lazy-views.ts";
import { FilesEdge } from "./FilesEdge.tsx";
import { STARTING_FILES_WIDTH } from "./files-width.ts";

export function FilesPanel(): ReactNode {
  const desk = useDesk();
  const folder = useDeskState((state) => state.folder);
  const width = useDeskState((state) => state.settings.filesWidth ?? STARTING_FILES_WIDTH);
  const panel = useRef<HTMLElement>(null);
  const takesFile = useStage(({ heldUri, isFromList }) => heldUri !== undefined && !isFromList);
  const isOverIt = useStage(({ dropping }) => dropping === "off");
  return (
    <aside ref={panel} className="files-panel" data-file-list aria-label="Files" style={{ width }}>
      {folder ? (
        <LazyFileTree.Component />
      ) : (
        <div className="files-empty">
          <p>Open a folder to see its files here.</p>
          <Button className="key" onClick={() => void desk.openFolderDialog()}>
            Open folder
          </Button>
        </div>
      )}
      {takesFile && (
        <p className="take-off" data-hit={isOverIt || undefined}>
          Drop here to close it
        </p>
      )}
      <FilesEdge panel={panel} width={width} />
    </aside>
  );
}
