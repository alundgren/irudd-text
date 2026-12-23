import type { Mark, Point } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { stepBack } from "../app/commands.ts";
import { useDesk, useGlass } from "../app/desk-context.ts";
import { fileNameOf } from "../files/file-names.ts";
import { bindDrawing, type AboutDrawing } from "../glass/drawing.ts";
import { MarkLayer } from "../glass/MarkLayer.tsx";
import type { PlacedMark } from "../glass/mark-geometry.ts";
import { drawnScaleOf, type Pane } from "../glass/panes.ts";
import { zoomByWheel } from "../strip/strip-gestures.ts";
import { usePreviewUrl } from "./use-preview-url.ts";

const DESCRIBE_WITHIN_MS = 250;
const MOST_ZOOM_PIXELS = 240;
const LONGEST_ELEMENT_NAME = 300;
const LONGEST_LINK = 2_000;
const LINK_START = /^(?:https?|mailto):/i;

type FrameMessage =
  | { readonly kind: "place"; readonly scrollLeft: number; readonly scrollTop: number }
  | { readonly kind: "zoom"; readonly deltaY: number }
  | { readonly kind: "link"; readonly url: string }
  | { readonly kind: "touched" }
  | { readonly kind: "escape" }
  | { readonly kind: "described"; readonly id: string; readonly element?: string };

function hasNumbers(data: Readonly<Record<string, unknown>>, names: readonly string[]): boolean {
  return names.every((name) => typeof data[name] === "number" && Number.isFinite(data[name]));
}

function isShortText(value: unknown, longest: number): value is string {
  return typeof value === "string" && value.length <= longest;
}

function readFrameMessage(data: unknown): FrameMessage | undefined {
  if (typeof data !== "object" || data === null || !("iruddPreview" in data)) {
    return undefined;
  }
  const message = data as Readonly<Record<string, unknown>>;
  const checks: Readonly<Record<FrameMessage["kind"], boolean>> = {
    place: hasNumbers(message, ["scrollLeft", "scrollTop"]),
    zoom:
      hasNumbers(message, ["deltaY"]) && Math.abs(Number(message["deltaY"])) <= MOST_ZOOM_PIXELS,
    link: isShortText(message["url"], LONGEST_LINK) && LINK_START.test(message["url"]),
    touched: true,
    escape: true,
    described:
      typeof message["id"] === "string" &&
      (message["element"] === undefined || isShortText(message["element"], LONGEST_ELEMENT_NAME)),
  };
  const isKnown = checks[message["kind"] as FrameMessage["kind"]];
  return isKnown ? (message as unknown as FrameMessage) : undefined;
}

export function FramePage({
  uri,
  place,
}: {
  readonly uri: DocumentUri;
  readonly place: (mark: Mark) => PlacedMark;
}): ReactNode {
  const desk = useDesk();
  const url = usePreviewUrl(uri);
  const isMarking = useGlass((state) => state.tool !== "cursor");
  const holder = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const glass = useRef<HTMLDivElement>(null);
  const scrolled = useRef<Point>({ x: 0, y: 0 });
  const waitingForDescription = useRef(new Map<string, (element: string | undefined) => void>());
  const [width, setWidth] = useState(0);
  const [shift, setShift] = useState<Point>({ x: 0, y: 0 });

  useLayoutEffect(() => {
    const element = holder.current;
    const surface = glass.current;
    if (!element || !surface) {
      return undefined;
    }
    const post = (message: Readonly<Record<string, unknown>>): void => {
      frame.current?.contentWindow?.postMessage(message, "*");
    };
    const describe = (points: readonly Point[]): Promise<AboutDrawing> => {
      const id = crypto.randomUUID();
      const xs = points.map((point) => point.x);
      const ys = points.map((point) => point.y);
      const centre = {
        x: (Math.min(...xs) + Math.max(...xs)) / 2 - scrolled.current.x,
        y: (Math.min(...ys) + Math.max(...ys)) / 2 - scrolled.current.y,
      };
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          waitingForDescription.current.delete(id);
          resolve({});
        }, DESCRIBE_WITHIN_MS);
        waitingForDescription.current.set(id, (described) => {
          clearTimeout(timer);
          resolve({ element: described });
        });
        post({ kind: "describe", id, ...centre });
      });
    };
    const scaleOf = (): number => drawnScaleOf(element);
    const pane: Pane = {
      uri,
      space: "page",
      element,
      origin: () => {
        const { left, top } = element.getBoundingClientRect();
        const scale = scaleOf();
        return { x: left - scrolled.current.x * scale, y: top - scrolled.current.y * scale };
      },
      scrollTop: () => scrolled.current.y,
      scrollTo: (top) => post({ kind: "scrollTo", left: scrolled.current.x, top }),
      grid: () => undefined,
      place,
      topOfOffset: () => undefined,
      lineAtTop: () => undefined,
      topOfLine: () => undefined,
      contentHeight: () => 0,
    };
    const isUsedByPerson = (): boolean => document.activeElement === frame.current;
    const takeUserMessage = (message: FrameMessage): void => {
      if (message.kind === "link") {
        desk.state.patch({ linkToConfirm: message.url });
      } else if (message.kind === "touched") {
        desk.activateSheet(uri);
      } else if (message.kind === "escape") {
        stepBack(desk);
      }
    };
    const takeMessage = (message: FrameMessage): void => {
      switch (message.kind) {
        case "place":
          scrolled.current = { x: message.scrollLeft, y: message.scrollTop };
          setShift(scrolled.current);
          desk.panes.moved();
          return;
        case "zoom": {
          if (!frame.current?.matches(":hover")) {
            return;
          }
          const { left, width, top } = element.getBoundingClientRect();
          zoomByWheel(desk.stage, message.deltaY, { x: left + width / 2, y: top });
          return;
        }
        case "described":
          waitingForDescription.current.get(message.id)?.(message.element);
          waitingForDescription.current.delete(message.id);
          return;
        default:
          if (isUsedByPerson()) {
            takeUserMessage(message);
          }
      }
    };
    const onMessage = (event: MessageEvent): void => {
      const message = readFrameMessage(event.data);
      if (message && event.source === frame.current?.contentWindow) {
        takeMessage(message);
      }
    };
    const onLoad = (): void => {
      post({ kind: "scrollTo", left: scrolled.current.x, top: scrolled.current.y });
    };
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
        post({ kind: "scrollBy", top: event.deltaY });
      }
    };
    const frameElement = frame.current;
    window.addEventListener("message", onMessage);
    frameElement?.addEventListener("load", onLoad);
    surface.addEventListener("wheel", onWheel, { passive: true });
    const observer = new ResizeObserver(() => setWidth(element.offsetWidth));
    observer.observe(element);
    const removePane = desk.panes.add(pane);
    const stopDrawing = bindDrawing({ desk, pane, surface, describe });
    return () => {
      observer.disconnect();
      window.removeEventListener("message", onMessage);
      frameElement?.removeEventListener("load", onLoad);
      surface.removeEventListener("wheel", onWheel);
      stopDrawing();
      removePane();
    };
  }, [desk, place, uri]);

  return (
    <div ref={holder} className="page-pane frame-pane" data-pane="page">
      <iframe
        ref={frame}
        title={fileNameOf(uri)}
        src={url}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
      />
      <div ref={glass} className="frame-glass" data-marking={isMarking || undefined}>
        <div style={{ transform: `translate(${-shift.x}px, ${-shift.y}px)` }}>
          <MarkLayer uri={uri} space="page" width={width} place={place} />
        </div>
      </div>
    </div>
  );
}
