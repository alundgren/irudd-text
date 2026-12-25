import { linesOfAnchor, type DocumentUri } from "@irudd-text/core";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDesk } from "../app/desk-context.ts";
import { bindDrawing } from "../glass/drawing.ts";
import { MarkLayer } from "../glass/MarkLayer.tsx";
import { placeShape, pointsToDraw } from "../glass/mark-geometry.ts";
import type { Pane } from "../glass/panes.ts";
import type { AttachedTextSurface, TextSurface } from "../session/text-surfaces.ts";

function paneOfText(uri: DocumentUri, text: TextSurface, attached: AttachedTextSurface): Pane {
  const { host, surface } = attached;
  const { grid } = text;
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
  const [contentElement, setContentElement] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const attached = text.attach();
    const { host, surface } = attached;
    const saved = desk.scrollOf(uri, "text");
    host.dataset["scrolls"] = "";
    host.dataset["pane"] = "text";
    holder.current?.append(host);
    host.scrollTop = saved.top;
    host.scrollLeft = saved.left;
    text.afterAttach();
    setContentElement(surface.contentElement);
    const pane = paneOfText(uri, text, attached);
    const removePane = desk.panes.add(pane);
    const stopDrawing = bindDrawing({ desk, pane, surface: host });
    const onScroll = (): void => {
      desk.rememberScroll(uri, "text", { top: host.scrollTop, left: host.scrollLeft });
      desk.panes.moved();
    };
    host.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(() => setWidth(host.clientWidth));
    observer.observe(host);
    return () => {
      desk.rememberScroll(uri, "text", { top: host.scrollTop, left: host.scrollLeft });
      observer.disconnect();
      host.removeEventListener("scroll", onScroll);
      stopDrawing();
      removePane();
      setContentElement(null);
      text.detach();
    };
  }, [desk, text, uri]);

  return (
    <div ref={holder} className="text-pane">
      {contentElement &&
        createPortal(
          <MarkLayer
            uri={uri}
            space="text"
            width={width}
            place={(mark) => placeShape(mark.kind, pointsToDraw(mark, text.grid()))}
          />,
          contentElement,
        )}
    </div>
  );
}
