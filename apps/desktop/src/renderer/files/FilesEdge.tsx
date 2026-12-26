import {
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useDesk } from "../app/desk-context.ts";
import {
  NARROWEST_FILES,
  STARTING_FILES_WIDTH,
  WIDEST_FILES,
  withinFilesWidth,
} from "./files-width.ts";

const KEY_STEP = 16;
const KEY_DIRECTIONS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

export function FilesEdge({
  panel,
  width,
}: {
  readonly panel: RefObject<HTMLElement | null>;
  readonly width: number;
}): ReactNode {
  const desk = useDesk();
  const drag = useRef<
    { readonly startX: number; readonly startWidth: number; width: number } | undefined
  >(undefined);
  const setWidth = (next: number): void => desk.changeSettings({ filesWidth: next });

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button === 0) {
      event.currentTarget.setPointerCapture(event.pointerId);
      const startWidth = panel.current?.offsetWidth ?? width;
      drag.current = { startX: event.clientX, startWidth, width };
    }
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current && panel.current) {
      const { startX, startWidth } = drag.current;
      drag.current.width = withinFilesWidth(startWidth + event.clientX - startX);
      panel.current.style.width = `${drag.current.width}px`;
    }
  };
  const letGo = (): void => {
    const dragged = drag.current;
    drag.current = undefined;
    if (dragged && dragged.width !== width) {
      setWidth(dragged.width);
    }
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    const direction = KEY_DIRECTIONS[event.key];
    if (direction !== undefined) {
      event.preventDefault();
      setWidth(width + direction * KEY_STEP);
    }
  };

  return (
    <div
      className="files-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the file list"
      aria-valuemin={NARROWEST_FILES}
      aria-valuemax={WIDEST_FILES}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onKeyDown={onKeyDown}
      onDoubleClick={() => setWidth(STARTING_FILES_WIDTH)}
    />
  );
}
