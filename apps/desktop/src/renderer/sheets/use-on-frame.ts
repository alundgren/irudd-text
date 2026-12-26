import { useLayoutEffect, useRef } from "react";
import { useDesk } from "../app/desk-context.ts";
import type { Box } from "./window-layout.ts";

export function useOnFrame(place: () => void): void {
  const { stage } = useDesk();
  const latest = useRef(place);
  useLayoutEffect(() => {
    latest.current = place;
    place();
  });
  useLayoutEffect(() => stage.onFrame(() => latest.current()), [stage]);
}

const lastPlacedBox = new WeakMap<HTMLElement, Box | undefined>();

function sameBox(one: Box | undefined, other: Box | undefined): boolean {
  if (one === other) {
    return true;
  }
  return (
    one !== undefined &&
    other !== undefined &&
    one.left === other.left &&
    one.top === other.top &&
    one.width === other.width &&
    one.height === other.height
  );
}

export function putAt(element: HTMLElement | null | undefined, box: Box | undefined): void {
  if (!element) {
    return;
  }
  if (lastPlacedBox.has(element) && sameBox(lastPlacedBox.get(element), box)) {
    return;
  }
  lastPlacedBox.set(element, box);
  element.hidden = box === undefined;
  if (box) {
    element.style.transform = `translate(${box.left}px, ${box.top}px)`;
    element.style.width = `${box.width}px`;
    element.style.height = `${box.height}px`;
  }
}
