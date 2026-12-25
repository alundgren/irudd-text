import type { DocumentUri, Text } from "@irudd-text/core";
import { useCallback, useSyncExternalStore } from "react";
import { useDesk } from "../app/desk-context.ts";

const SAME_FRAME_PREVIEW_MAX_CHARS = 65_536;
const SAME_FRAME_PREVIEW_BUDGET_MS = 4;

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
      let lastRenderMs = 0;
      const unsubscribe = lastTextChange.subscribe(() => {
        if (lastTextChange.get().uri !== uri || cancelScheduled !== undefined) {
          return;
        }
        const length = surfaces.at(uri)?.grid().text.length ?? 0;
        const canUpdateSameFrame =
          length <= SAME_FRAME_PREVIEW_MAX_CHARS && lastRenderMs < SAME_FRAME_PREVIEW_BUDGET_MS;
        const schedule = canUpdateSameFrame ? scheduleTask : scheduleAfterPaint;
        cancelScheduled = schedule(() => {
          cancelScheduled = undefined;
          const startedAt = performance.now();
          onChange();
          lastRenderMs = performance.now() - startedAt;
        });
      });
      return () => {
        unsubscribe();
        cancelScheduled?.();
        cancelScheduled = undefined;
      };
    },
    [lastTextChange, surfaces, uri],
  );
  return useSyncExternalStore(subscribe, () => surfaces.at(uri)?.grid().text);
}
