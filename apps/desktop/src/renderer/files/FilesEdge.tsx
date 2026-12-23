import {
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useDesk } from "../app/desk-context.ts";

export const STARTING_FILES_WIDTH = 246;
const NARROWEST = 150;
const WIDEST = 720;
const KEY_STEP = 16;
const KEY_DIRECTIONS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

function withinLimits(width: number): number {
  return Math.round(Math.max(NARROWEST, Math.min(WIDEST, width)));
}

export function FilesEdge({
  panel,
  width,
}: {
  readonly panel: RefObject<HTMLElement | null>;
  readonly width: number;
}): ReactNode {
  const desk = useDesk();
  const drag = useRef<{ readonly startX: number; width: number } | undefined>(undefined);
  const setWidth = (next: number): void => desk.changeSettings({ filesWidth: withinLimits(next) });

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button === 0) {
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { startX: event.clientX, width };
    }
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current && panel.current) {
      drag.current.width = withinLimits(width + event.clientX - drag.current.startX);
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
      aria-valuemin={NARROWEST}
      aria-valuemax={WIDEST}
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
