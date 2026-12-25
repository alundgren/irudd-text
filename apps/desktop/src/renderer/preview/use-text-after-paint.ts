import type { DocumentUri, Text } from "@irudd-text/core";
import { useCallback, useSyncExternalStore } from "react";
import { useDesk } from "../app/desk-context.ts";

function scheduleTask(callback: () => void): () => void {
  let cancelled = false;
  if (typeof MessageChannel === "function") {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      if (!cancelled) {
        callback();
      }
    };
    channel.port2.postMessage(undefined);
    return () => {
      cancelled = true;
      channel.port1.onmessage = null;
      channel.port1.close();
      channel.port2.close();
    };
  }
  const timer = window.setTimeout(() => {
    if (!cancelled) {
      callback();
    }
  }, 0);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
  };
}

function scheduleAfterPaint(callback: () => void): () => void {
  let cancelled = false;
  let cancelInner: (() => void) | undefined;
  const frame = requestAnimationFrame(() => {
    if (!cancelled) {
      cancelInner = scheduleTask(callback);
    }
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(frame);
    cancelInner?.();
  };
}

export function useTextAfterPaint(uri: DocumentUri): Text | undefined {
  const { lastTextChange, surfaces } = useDesk();
  const subscribe = useCallback(
    (onChange: () => void) => {
      let cancelScheduled: (() => void) | undefined;
      const unsubscribe = lastTextChange.subscribe(() => {
        if (lastTextChange.get().uri !== uri || cancelScheduled !== undefined) {
          return;
        }
        cancelScheduled = scheduleAfterPaint(() => {
          cancelScheduled = undefined;
          onChange();
        });
      });
      return () => {
        unsubscribe();
        cancelScheduled?.();
        cancelScheduled = undefined;
      };
    },
    [lastTextChange, uri],
  );
  return useSyncExternalStore(subscribe, () => surfaces.at(uri)?.grid().text);
}
