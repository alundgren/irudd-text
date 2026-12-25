import { linesOfAnchor, type DocumentUri } from "@irudd-text/core";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDesk } from "../app/desk-context.ts";
import { bindDrawing } from "../glass/drawing.ts";
import { MarkLayer } from "../glass/MarkLayer.tsx";
import { placeShape, pointsToDraw } from "../glass/mark-geometry.ts";
import type { Pane } from "../glass/panes.ts";
import type { TextSurface } from "../session/text-surfaces.ts";
import { WalkLight } from "../walk/WalkLight.tsx";

function paneOfText(uri: DocumentUri, text: TextSurface): Pane {
  const { host, surface, grid } = text;
  return {
    uri,
    space: "text",
    element: host,
    origin: () => {
      const { left, top } = surface.contentElement.getBoundingClientRect();
      return { x: left, y: top };
    },
    scrollTop: () => host.scrollTop,
    scrollTo: (top) => {
      host.scrollTop = top;
    },
    grid,
    place: (mark) => placeShape(mark.kind, pointsToDraw(mark, grid())),
    topOfOffset: (offset) => {
      const { text: content, lineHeight } = grid();
      return (linesOfAnchor(content, { from: offset, to: offset }).startLine - 1) * lineHeight;
    },
    lineAtTop: () => host.scrollTop / grid().lineHeight + 1,
    topOfLine: (line) => (line - 1) * grid().lineHeight,
  };
}

export function TextPane({
  uri,
  text,
}: {
  readonly uri: DocumentUri;
  readonly text: TextSurface;
}): ReactNode {
  const desk = useDesk();
  const holder = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const { host } = text;
    const scrollTop = Number(host.dataset["scrollTop"] ?? 0);
    host.dataset["scrolls"] = "";
    host.dataset["pane"] = "text";
    holder.current?.append(host);
    host.scrollTop = scrollTop;
    const pane = paneOfText(uri, text);
    const removePane = desk.panes.add(pane);
    const stopDrawing = bindDrawing({ desk, pane, surface: host });
    const onScroll = (): void => {
      host.dataset["scrollTop"] = String(host.scrollTop);
      desk.panes.moved();
    };
    host.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(() => setWidth(host.clientWidth));
    observer.observe(host);
    return () => {
      observer.disconnect();
      host.removeEventListener("scroll", onScroll);
      stopDrawing();
      removePane();
    };
  }, [desk, text, uri]);

  return (
    <div ref={holder} className="text-pane">
      {createPortal(
        <>
          <WalkLight uri={uri} grid={text.grid} />
          <MarkLayer
            uri={uri}
            space="text"
            width={width}
            place={(mark) => placeShape(mark.kind, pointsToDraw(mark, text.grid()))}
          />
        </>,
        text.surface.contentElement,
      )}
    </div>
  );
}
