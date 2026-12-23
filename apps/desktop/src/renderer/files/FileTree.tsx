import { useEffect, useRef, type ReactNode } from "react";
import { useDesk, useStrip } from "../app/desk-context.ts";
import { FileTreeView } from "../file-tree/file-tree-view.ts";
import { dragFromList } from "../strip/hand-gestures.ts";

export function FileTree(): ReactNode {
  const desk = useDesk();
  const sheets = useStrip((strip) => strip.sheets);
  const activeUri = useStrip((strip) => strip.activeUri);
  const place = useRef<HTMLDivElement>(null);
  const shown = useRef<FileTreeView>(undefined);

  useEffect(() => {
    const container = document.createElement("div");
    container.className = "tree-scroller";
    place.current?.append(container);
    const view = new FileTreeView({
      container,
      model: desk.tree.model,
      onOpenFile: (uri) => void desk.openUri(uri),
      onKeepFile: (uri) => desk.keepSheet(uri),
      onPressFile: (uri, event) => dragFromList(desk, uri, event),
    });
    shown.current = view;
    const stopListening = desk.tree.subscribe(() => view.render());
    view.render();
    return () => {
      stopListening();
      view.dispose();
      container.remove();
      shown.current = undefined;
    };
  }, [desk]);

  useEffect(() => {
    shown.current?.setOpenFiles(new Set(sheets.map((sheet) => sheet.uri)), activeUri);
  }, [activeUri, desk, sheets]);

  useEffect(() => {
    let isCurrent = true;
    if (activeUri !== undefined) {
      void desk.tree.openFoldersAbove(activeUri).then((rowIndex) => {
        if (isCurrent && rowIndex !== undefined) {
          shown.current?.showRow(rowIndex);
        }
      });
    }
    return () => {
      isCurrent = false;
    };
  }, [activeUri, desk]);

  return <div ref={place} className="tree-place" />;
}
