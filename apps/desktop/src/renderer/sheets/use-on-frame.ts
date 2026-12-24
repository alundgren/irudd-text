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

export function putAt(element: HTMLElement | null | undefined, box: Box | undefined): void {
  if (!element) {
    return;
  }
  element.hidden = box === undefined;
  if (box) {
    element.style.transform = `translate(${box.left}px, ${box.top}px)`;
    element.style.width = `${box.width}px`;
    element.style.height = `${box.height}px`;
  }
}
