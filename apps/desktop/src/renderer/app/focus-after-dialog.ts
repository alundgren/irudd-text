import { useEffect, useRef } from "react";
import type { DocumentUri } from "@irudd-text/core";
import { useDesk } from "./desk-context.ts";

export function useFocusAfterDialog(isOpen: boolean): () => HTMLElement | undefined {
  const desk = useDesk();
  const openedOver = useRef<DocumentUri>(undefined);
  useEffect(() => {
    if (isOpen) {
      openedOver.current = desk.arrangement.get().activeUri;
    }
  }, [desk, isOpen]);
  return () => {
    const { activeUri } = desk.arrangement.get();
    return activeUri === openedOver.current
      ? undefined
      : desk.surfaces.at(activeUri)?.surface.textElement;
  };
}
