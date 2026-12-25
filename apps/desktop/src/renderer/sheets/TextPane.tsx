import { linesOfAnchor, type DocumentUri } from "@irudd-text/core";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDesk, useGlass } from "../app/desk-context.ts";
import { LazyMarkLayer } from "../app/lazy-views.ts";
import { bindDrawing } from "../glass/drawing.ts";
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
    scrollLeft: () => host.scrollLeft,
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

function TextMarkOverlay({
  uri,
  text,
  attached,
}: {
  readonly uri: DocumentUri;
  readonly text: TextSurface;
  readonly attached: AttachedTextSurface;
}): ReactNode {
  const [width, setWidth] = useState(() => attached.host.clientWidth);

  useLayoutEffect(() => {
    const { host } = attached;
    setWidth(host.clientWidth);
    const observer = new ResizeObserver(() => setWidth(host.clientWidth));
    observer.observe(host);
    return () => observer.disconnect();
  }, [attached]);

  return createPortal(
    <LazyMarkLayer.Component
      uri={uri}
      space="text"
      width={width}
      place={(mark) => placeShape(mark.kind, pointsToDraw(mark, text.grid()))}
    />,
    attached.surface.contentElement,
  );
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
  const attachedRef = useRef<AttachedTextSurface | undefined>(undefined);
  const [markTarget, setMarkTarget] = useState<AttachedTextSurface | undefined>(undefined);
  const hasMarks = useGlass(
    ({ drafts, questions }) =>
      drafts.some((mark) => mark.uri === uri && mark.space === "text") ||
      questions.some((question) =>
        question.marks.some((mark) => mark.uri === uri && mark.space === "text"),
      ),
  );

  useLayoutEffect(() => {
    const parent = holder.current;
    if (!parent) {
      return undefined;
    }
    const saved = desk.scrollOf(uri, "text");
    const attached = text.attach(parent, saved);
    attachedRef.current = attached;
    const { host } = attached;
    const pane = paneOfText(uri, text, attached);
    const removePane = desk.panes.add(pane);
    const stopDrawing = bindDrawing({ desk, pane, surface: host });
    const saveScroll = (): void => {
      if (!desk.surfaces.isPictured(uri) && (host.clientHeight > 0 || host.clientWidth > 0)) {
        desk.rememberScroll(uri, "text", { top: host.scrollTop, left: host.scrollLeft });
      }
    };
    const onScroll = (): void => {
      saveScroll();
      desk.panes.moved();
    };
    host.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      saveScroll();
      host.removeEventListener("scroll", onScroll);
      stopDrawing();
      removePane();
      attachedRef.current = undefined;
      setMarkTarget(undefined);
      text.detach(uri, attached);
    };
  }, [desk, text, uri]);

  useLayoutEffect(() => {
    setMarkTarget(hasMarks ? attachedRef.current : undefined);
  }, [desk, hasMarks, text, uri]);

  return (
    <div ref={holder} className="text-pane">
      {hasMarks && markTarget && <TextMarkOverlay uri={uri} text={text} attached={markTarget} />}
    </div>
  );
}
