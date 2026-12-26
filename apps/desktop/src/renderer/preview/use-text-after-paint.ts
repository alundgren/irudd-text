import type { DocumentUri, Text } from "@irudd-text/core";
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useDesk } from "../app/desk-context.ts";

const SAME_FRAME_PREVIEW_MAX_CHARS = 65_536;
const SAME_FRAME_PREVIEW_BUDGET_MS = 6;
const RENDER_EMA_PREVIOUS_WEIGHT = 0.7;
const RENDER_EMA_CURRENT_WEIGHT = 0.3;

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

function scheduleMicrotask(callback: () => void): () => void {
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) {
      callback();
    }
  });
  return () => {
    cancelled = true;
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
  const avgRenderMsRef = useRef(0);
  const pendingRenderStartRef = useRef<number | undefined>(undefined);
  const subscribe = useCallback(
    (onChange: () => void) => {
      let cancelScheduled: (() => void) | undefined;
      const unsubscribe = lastTextChange.subscribe(() => {
        if (lastTextChange.get().uri !== uri || cancelScheduled !== undefined) {
          return;
        }
        const length = surfaces.at(uri)?.grid().text.length ?? 0;
        const canUpdateSameFrame =
          length <= SAME_FRAME_PREVIEW_MAX_CHARS &&
          avgRenderMsRef.current < SAME_FRAME_PREVIEW_BUDGET_MS;
        const schedule = canUpdateSameFrame ? scheduleMicrotask : scheduleAfterPaint;
        cancelScheduled = schedule(() => {
          cancelScheduled = undefined;
          pendingRenderStartRef.current = performance.now();
          onChange();
        });
      });
      return () => {
        unsubscribe();
        cancelScheduled?.();
        cancelScheduled = undefined;
        pendingRenderStartRef.current = undefined;
      };
    },
    [lastTextChange, surfaces, uri],
  );
  const text = useSyncExternalStore(subscribe, () => surfaces.at(uri)?.grid().text);
  useLayoutEffect(() => {
    const startedAt = pendingRenderStartRef.current;
    if (startedAt === undefined) {
      return;
    }
    pendingRenderStartRef.current = undefined;
    const elapsed = performance.now() - startedAt;
    const previous = avgRenderMsRef.current;
    avgRenderMsRef.current =
      previous === 0
        ? elapsed
        : previous * RENDER_EMA_PREVIOUS_WEIGHT + elapsed * RENDER_EMA_CURRENT_WEIGHT;
  }, [text]);
  return text;
}
