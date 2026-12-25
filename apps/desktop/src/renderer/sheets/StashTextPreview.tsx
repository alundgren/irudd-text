import type { DocumentUri } from "@irudd-text/core";
import { drawTextPicture, languageForName } from "@irudd-text/editor-view";
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import type { TextSurface } from "../session/text-surfaces.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { HEADER_HEIGHT, PAGE_WIDTH } from "./window-layout.ts";

const MIN_PREVIEW_RESOLUTION = 0.5;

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
    const draw = (): void => {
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
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(host);
    return () => {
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
