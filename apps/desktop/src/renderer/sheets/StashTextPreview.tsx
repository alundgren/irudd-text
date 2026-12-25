import type { DocumentUri } from "@irudd-text/core";
import { drawTextPicture, languageForName } from "@irudd-text/editor-view";
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import type { TextSurface } from "../session/text-surfaces.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { HEADER_HEIGHT, PAGE_WIDTH } from "./window-layout.ts";

const MIN_PREVIEW_RESOLUTION = 0.5;
const PREVIEWS_DRAWN_PER_FRAME = 2;

const pendingDraws = new Set<() => void>();
let drawFrame: number | undefined;
let drawnInCurrentBurst = 0;
let resetBurstScheduled = false;

function scheduleBurstReset(): void {
  if (resetBurstScheduled) {
    return;
  }
  resetBurstScheduled = true;
  queueMicrotask(() => {
    resetBurstScheduled = false;
    drawnInCurrentBurst = 0;
  });
}

function flushPendingDraws(): void {
  drawFrame = undefined;
  let count = 0;
  for (const run of pendingDraws) {
    pendingDraws.delete(run);
    run();
    if (++count >= PREVIEWS_DRAWN_PER_FRAME) {
      break;
    }
  }
  if (pendingDraws.size > 0) {
    drawFrame = requestAnimationFrame(flushPendingDraws);
  }
}

function schedulePreviewDraw(draw: () => void): () => void {
  if (typeof requestAnimationFrame !== "function") {
    draw();
    return () => undefined;
  }
  if (drawnInCurrentBurst < PREVIEWS_DRAWN_PER_FRAME && pendingDraws.size === 0) {
    drawnInCurrentBurst++;
    scheduleBurstReset();
    draw();
    return () => undefined;
  }
  pendingDraws.add(draw);
  drawFrame ??= requestAnimationFrame(flushPendingDraws);
  return () => {
    pendingDraws.delete(draw);
    if (pendingDraws.size === 0 && drawFrame !== undefined) {
      cancelAnimationFrame(drawFrame);
      drawFrame = undefined;
    }
  };
}

export function StashTextPreview({
  uri,
  text,
}: {
  readonly uri: DocumentUri;
  readonly text: TextSurface;
}): ReactNode {
  const desk = useDesk();
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textSize = useDeskState((state) => state.settings.textSize);
  const subscribe = useCallback(
    (onChange: () => void) =>
      desk.lastTextChange.subscribe(() => {
        if (desk.lastTextChange.get().uri === uri) {
          onChange();
        }
      }),
    [desk.lastTextChange, uri],
  );
  const content = useSyncExternalStore(subscribe, () => text.grid().text);

  useLayoutEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) {
      return undefined;
    }
    let lastDrawnKey = "";
    let cancelScheduled: (() => void) | undefined;
    const drawNow = (): void => {
      const { lineHeight } = text.grid();
      const saved = desk.scrollOf(uri, "text");
      const { layout } = desk.stage.stashFrame();
      const bodyHeight = Math.max(lineHeight, (layout.card.height - HEADER_HEIGHT) / layout.zoom);
      const firstLine = Math.max(1, Math.floor(saved.top / lineHeight) + 1);
      const visibleLines = Math.max(1, Math.ceil(bodyHeight / lineHeight) + 1);
      const lastLine = Math.min(content.lines, firstLine + visibleLines - 1);
      const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
      const resolution = Math.max(MIN_PREVIEW_RESOLUTION, layout.zoom * dpr);
      const key = `${firstLine}:${lastLine}:${lineHeight}:${resolution}:${saved.left}:${layout.card.width}:${layout.card.height}`;
      if (key === lastDrawnKey) {
        return;
      }
      lastDrawnKey = key;
      drawTextPicture(canvas, host, {
        text: content,
        firstLine,
        lastLine,
        language: languageForName(fileNameOf(uri)),
        lineHeight,
        resolution,
        width: PAGE_WIDTH,
        scrollLeft: saved.left,
        cssScale: layout.zoom,
      });
      canvas.style.width = "100%";
      canvas.style.height = "auto";
    };
    const requestDraw = (): void => {
      cancelScheduled?.();
      cancelScheduled = schedulePreviewDraw(drawNow);
    };
    requestDraw();
    const observer = new ResizeObserver(requestDraw);
    observer.observe(host);
    return () => {
      cancelScheduled?.();
      observer.disconnect();
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [content, desk, text, textSize, uri]);

  return (
    <div ref={hostRef} className="stash-text-preview">
      <canvas ref={canvasRef} aria-hidden="true" />
    </div>
  );
}
