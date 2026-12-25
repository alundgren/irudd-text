import type { Point } from "@irudd-text/authority";
import type { CSSProperties, PointerEvent } from "react";
import { useRef } from "react";
import { useDesk } from "../app/desk-context.ts";
import { useStore } from "../shared/store.ts";

export const AT_HOME: Point = { x: 0.5, y: 1 };
const LEFT_BUTTON = 0;
const STAYS_PUT = "button, textarea, a, .reply-text";

interface Grip {
  readonly pointerId: number;
  readonly from: Point;
  readonly at: Point;
  readonly room: Point;
}

export interface MessagePlace {
  readonly style: CSSProperties;
  readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
  readonly onDoubleClick: (event: { readonly target: EventTarget }) => void;
}

function isOnSurface(target: EventTarget): boolean {
  return (target as Element).closest(STAYS_PUT) === null;
}

function partOf(start: number, moved: number, room: number): number {
  return room > 0 ? Math.max(0, Math.min(1, start + moved / room)) : start;
}

export function useMessagePlace(): MessagePlace {
  const { messagePlace } = useDesk();
  const { x, y } = useStore(messagePlace, (place) => place);
  const grip = useRef<Grip>(undefined);
  const letGo = (): void => {
    grip.current = undefined;
  };
  return {
    style: { "--x": x, "--y": y } as CSSProperties,
    onPointerDown: (event) => {
      const box = event.currentTarget;
      const around = box.offsetParent;
      if (event.button !== LEFT_BUTTON || !isOnSurface(event.target) || !around) {
        return;
      }
      event.preventDefault();
      box.setPointerCapture(event.pointerId);
      const style = getComputedStyle(box);
      const edge = Number.parseFloat(style.getPropertyValue("--edge-room"));
      const rail = Number.parseFloat(style.getPropertyValue("--rail-room")) || 0;
      grip.current = {
        pointerId: event.pointerId,
        from: { x: event.clientX, y: event.clientY },
        at: messagePlace.get(),
        room: {
          x: around.clientWidth - box.offsetWidth - 2 * edge,
          y: around.clientHeight - box.offsetHeight - 2 * edge - rail,
        },
      };
    },
    onPointerMove: (event) => {
      const { current } = grip;
      if (current?.pointerId === event.pointerId) {
        const { from, at, room } = current;
        messagePlace.set({
          x: partOf(at.x, event.clientX - from.x, room.x),
          y: partOf(at.y, event.clientY - from.y, room.y),
        });
      }
    },
    onPointerUp: letGo,
    onPointerCancel: letGo,
    onDoubleClick: (event) => {
      if (isOnSurface(event.target)) {
        messagePlace.set(AT_HOME);
      }
    },
  };
}
