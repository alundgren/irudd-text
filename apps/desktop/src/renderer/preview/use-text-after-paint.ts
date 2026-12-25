import type { DocumentUri, Text } from "@irudd-text/core";
import { useCallback, useSyncExternalStore } from "react";
import { useDesk } from "../app/desk-context.ts";

export function useTextAfterPaint(uri: DocumentUri): Text | undefined {
  const { lastTextChange, surfaces } = useDesk();
  const subscribe = useCallback(
    (onChange: () => void) => {
      let frame: number | undefined;
      let task: number | undefined;
      const unsubscribe = lastTextChange.subscribe(() => {
        if (lastTextChange.get().uri !== uri) {
          return;
        }
        frame ??= requestAnimationFrame(() => {
          task = window.setTimeout(() => {
            frame = undefined;
            onChange();
          }, 0);
        });
      });
      return () => {
        unsubscribe();
        cancelAnimationFrame(frame ?? 0);
        window.clearTimeout(task);
      };
    },
    [lastTextChange, uri],
  );
  return useSyncExternalStore(subscribe, () => surfaces.at(uri)?.grid().text);
}
