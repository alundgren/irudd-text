import { useState, type MouseEvent, type ReactNode } from "react";
import { LazyFileMenuPopup } from "../app/lazy-views.ts";
import type { TreePlace } from "./file-tree-view.ts";
import type { FileMenuOpenRequest } from "./FileMenuPopup.tsx";

export function FileMenu({
  placeAt,
  children,
}: {
  readonly placeAt: (target: EventTarget) => TreePlace | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const [openRequest, setOpenRequest] = useState<FileMenuOpenRequest>();
  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const pointer = (event.nativeEvent as Partial<PointerEvent>).pointerType;
    const isKeyboard =
      event.button !== 2 && !event.ctrlKey && pointer !== "touch" && pointer !== "pen";
    const anchor = isKeyboard
      ? event.target instanceof HTMLElement
        ? event.target
        : event.currentTarget
      : { x: event.clientX, y: event.clientY };
    setOpenRequest({
      clicked: placeAt(event.target),
      anchor,
      isKeyboard,
      event: event.nativeEvent,
    });
  };
  return (
    <>
      <div className="tree-area" onContextMenu={onContextMenu}>
        {children}
      </div>
      {openRequest !== undefined && (
        <LazyFileMenuPopup.Component
          request={openRequest}
          onClose={() => setOpenRequest(undefined)}
        />
      )}
    </>
  );
}
