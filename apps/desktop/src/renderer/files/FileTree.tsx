import { useEffect, useRef, type ReactNode } from "react";
import { useDesk, useDeskState, useArrangement } from "../app/desk-context.ts";
import { LazyPagePane, LazySheetViewChoice } from "../app/lazy-views.ts";
import { FileTreeView } from "./file-tree-view.ts";
import { FileMenu } from "./FileMenu.tsx";
import { FolderHeading } from "./FolderHeading.tsx";
import { dragFromList } from "../sheets/hand-gestures.ts";

export function FileTree(): ReactNode {
  const desk = useDesk();
  const sheets = useArrangement(({ sheets }) => sheets);
  const activeUri = useArrangement(({ activeUri }) => activeUri);
  const placeToShow = useDeskState((state) => state.placeToShow);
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
      onPressFile: (uri, event) => dragFromList(desk, uri, event),
    });
    shown.current = view;
    const warmPreviewViews = (): void => {
      void LazyPagePane.preload().catch(() => undefined);
      void LazySheetViewChoice.preload().catch(() => undefined);
    };
    container.addEventListener("pointerdown", warmPreviewViews, { once: true, passive: true });
    container.addEventListener("keydown", warmPreviewViews, { once: true, passive: true });
    const stopListening = desk.tree.subscribe(() => view.render());
    view.render();
    return () => {
      container.removeEventListener("pointerdown", warmPreviewViews);
      container.removeEventListener("keydown", warmPreviewViews);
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
      void desk.tree.rowOf(activeUri).then((rowIndex) => {
        if (isCurrent && rowIndex !== undefined) {
          shown.current?.showRow(rowIndex);
        }
      });
    }
    return () => {
      isCurrent = false;
    };
  }, [activeUri, desk]);

  useEffect(() => {
    if (placeToShow) {
      const { uri, kind } = placeToShow;
      void desk.tree.rowOf(uri).then((rowIndex) => {
        if (rowIndex !== undefined) {
          shown.current?.showRow(rowIndex, kind === "open_folder" ? "top" : "nearest");
        }
        if (desk.state.get().placeToShow === placeToShow) {
          desk.state.patch({ placeToShow: undefined });
        }
      });
    }
  }, [desk, placeToShow]);

  return (
    <FileMenu placeAt={(target) => shown.current?.placeAt(target)}>
      <FolderHeading />
      <div ref={place} className="tree-place" />
    </FileMenu>
  );
}
