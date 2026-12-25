import type { Mark, Point } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { stepBack } from "../app/commands.ts";
import { useDesk, useDeskState, useGlass, useStage } from "../app/desk-context.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { bindDrawing, type AboutDrawing } from "../glass/drawing.ts";
import { MarkLayer } from "../glass/MarkLayer.tsx";
import { placeInBox, placeShape, type PlacedMark } from "../glass/mark-geometry.ts";
import { type Pane } from "../glass/panes.ts";
import { drawnScaleOf } from "@irudd-text/editor-view";
import type { Box } from "../sheets/window-layout.ts";
import type { WheelStep } from "../sheets/wheel-steps.ts";
import { usePreviewUrlState } from "./use-preview-url.ts";

const DESCRIBE_WITHIN_MS = 250;
const MOST_ZOOM_PIXELS = 240;
const LONGEST_ELEMENT_NAME = 300;
const LONGEST_PATH = 1_000;
const BOX_SIDES = ["left", "top", "width", "height"];
const LONGEST_LINK = 2_000;
const LINK_START = /^(?:https?|mailto):/i;

interface BoxOfElement extends Box {
  readonly path: string;
}

interface Described extends BoxOfElement {
  readonly element?: string;
}

type FrameMessage =
  | {
      readonly kind: "place";
      readonly scrollLeft: number;
      readonly scrollTop: number;
      readonly height?: number | undefined;
      readonly restoreId?: string | undefined;
    }
  | { readonly kind: "zoom"; readonly deltaY: number; readonly x: number; readonly y: number }
  | { readonly kind: "wheel"; readonly deltaX: number; readonly deltaY: number }
  | (Required<WheelStep> & { readonly kind: "pull" })
  | { readonly kind: "boxes"; readonly boxes: readonly BoxOfElement[] }
  | { readonly kind: "link"; readonly url: string }
  | { readonly kind: "touched" }
  | { readonly kind: "escape" }
  | (Described & { readonly kind: "described"; readonly id: string });

function hasNumbers(data: Readonly<Record<string, unknown>>, names: readonly string[]): boolean {
  return names.every((name) => typeof data[name] === "number" && Number.isFinite(data[name]));
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isFinite(value));
}

function isShortText(value: unknown, longest: number): value is string {
  return typeof value === "string" && value.length <= longest;
}

function isBoxOfElement(value: unknown): value is BoxOfElement {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const box = value as Readonly<Record<string, unknown>>;
  return isShortText(box["path"], LONGEST_PATH) && hasNumbers(box, BOX_SIDES);
}

function readFrameMessage(data: unknown): FrameMessage | undefined {
  if (typeof data !== "object" || data === null || !("iruddPreview" in data)) {
    return undefined;
  }
  const message = data as Readonly<Record<string, unknown>>;
  const checks: Readonly<Record<FrameMessage["kind"], boolean>> = {
    place:
      hasNumbers(message, ["scrollLeft", "scrollTop"]) &&
      isOptionalFiniteNumber(message["height"]) &&
      (message["restoreId"] === undefined || typeof message["restoreId"] === "string"),
    zoom:
      hasNumbers(message, ["deltaY", "x", "y"]) &&
      Math.abs(Number(message["deltaY"])) <= MOST_ZOOM_PIXELS,
    wheel: hasNumbers(message, ["deltaX", "deltaY"]),
    pull: hasNumbers(message, ["deltaMode", "deltaX", "deltaY", "wheelDeltaX", "wheelDeltaY"]),
    boxes: Array.isArray(message["boxes"]) && message["boxes"].every(isBoxOfElement),
    link: isShortText(message["url"], LONGEST_LINK) && LINK_START.test(message["url"]),
    touched: true,
    escape: true,
    described:
      typeof message["id"] === "string" &&
      isBoxOfElement(message) &&
      (message["element"] === undefined || isShortText(message["element"], LONGEST_ELEMENT_NAME)),
  };
  const isKnown = checks[message["kind"] as FrameMessage["kind"]];
  return isKnown ? (message as unknown as FrameMessage) : undefined;
}

function usePathsOfMarks(uri: DocumentUri): readonly string[] {
  const drafts = useGlass((state) => state.drafts);
  const questions = useGlass((state) => state.questions);
  return useMemo(() => {
    const marks = [...drafts, ...questions.flatMap((question) => question.marks)];
    const paths = marks.flatMap((mark) => (mark.uri === uri ? (mark.elementPath ?? []) : []));
    return [...new Set(paths)];
  }, [drafts, questions, uri]);
}

export function FramePage({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const desk = useDesk();
  const { url, isResolving } = usePreviewUrlState(uri);
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const isFrameLoading = isResolving || (url !== undefined && loadedUrl !== url);
  const isMarking = useGlass((state) => state.tool !== "cursor");
  const holder = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const glass = useRef<HTMLDivElement>(null);
  const savedPageScroll = desk.scrollOf(uri, "page");
  const scrolled = useRef<Point>({ x: savedPageScroll.left, y: savedPageScroll.top });
  const waitingForDescription = useRef(new Map<string, (described: Described) => void>());
  const [boxes, setBoxes] = useState<ReadonlyMap<string, Box>>(new Map());
  const paths = usePathsOfMarks(uri);
  const isCloseUp = useStage(({ closeUp }) => closeUp?.uri === uri);
  const isZoomed = useStage(({ closeUp }) => closeUp?.uri === uri && closeUp.zoom > 1);
  const takesPulls = useDeskState((state) => state.settings.stashGesture === "swipe_anywhere");
  const [width, setWidth] = useState(0);
  const [shift, setShift] = useState<Point>({ x: 0, y: 0 });

  const place = useCallback(
    (mark: Mark): PlacedMark | undefined => {
      if (mark.elementPath === undefined) {
        return placeShape(mark.kind, mark.points);
      }
      const box = boxes.get(mark.elementPath);
      return box && placeInBox(mark, box);
    },
    [boxes],
  );
  const latestPlace = useRef(place);
  const restoreScroll = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    latestPlace.current = place;
    desk.panes.moved();
  }, [desk, place]);

  const tellPage = useCallback((): void => {
    const page = frame.current?.contentWindow;
    page?.postMessage({ kind: "follow", paths }, "*");
    page?.postMessage({ kind: "closeUp", closeUp: { isOn: isCloseUp, isZoomed } }, "*");
    page?.postMessage({ kind: "pulls", isTaken: takesPulls && !isCloseUp }, "*");
  }, [isCloseUp, isZoomed, paths, takesPulls]);

  useEffect(() => {
    tellPage();
  }, [tellPage]);

  useLayoutEffect(() => {
    const element = holder.current;
    const surface = glass.current;
    if (!element || !surface) {
      return undefined;
    }
    const saved = desk.scrollOf(uri, "page");
    scrolled.current = { x: saved.left, y: saved.top };
    let pendingRestoreId: string | undefined =
      saved.top > 0 || saved.left > 0 ? crypto.randomUUID() : undefined;
    let isFrameLoaded = false;
    let retryRestoreOnLayout = false;
    const post = (message: Readonly<Record<string, unknown>>): void => {
      frame.current?.contentWindow?.postMessage(message, "*");
    };
    const postScrollRestore = (): void => {
      if (!isFrameLoaded || element.offsetHeight <= 0) {
        return;
      }
      retryRestoreOnLayout = false;
      post({
        kind: "scrollTo",
        left: scrolled.current.x,
        top: scrolled.current.y,
        ...(pendingRestoreId === undefined ? {} : { restoreId: pendingRestoreId }),
      });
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
        waitingForDescription.current.set(id, ({ element: name, path, ...sides }) => {
          clearTimeout(timer);
          const { left, top, width: wide, height } = sides;
          const box = { left, top, width: wide, height };
          setBoxes((known) => new Map(known).set(path, box));
          resolve({ element: name, elementPath: path, box });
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
      scrollLeft: () => scrolled.current.x,
      isScrollSettled: () => pendingRestoreId === undefined,
      scrollTo: (top) => post({ kind: "scrollTo", left: scrolled.current.x, top }),
      grid: () => undefined,
      place: (mark) => latestPlace.current(mark),
      topOfOffset: () => undefined,
      lineAtTop: () => undefined,
      topOfLine: () => undefined,
    };
    const zoom = ({ deltaY, x, y }: Extract<FrameMessage, { kind: "zoom" }>): void => {
      if (desk.stage.view.get().closeUp) {
        const { left, top } = element.getBoundingClientRect();
        desk.stage.pinchCloseUp(deltaY, left + x * scaleOf(), top + y * scaleOf());
      } else {
        desk.pinch(deltaY, performance.now(), uri);
      }
    };
    const scroll = (across: number, down: number): void => {
      const left = desk.stage.moveCloseUp(across, down);
      if (left.x !== 0 || left.y !== 0) {
        const zoom = desk.stage.view.get().closeUp?.zoom ?? 1;
        post({ kind: "scrollBy", left: left.x / zoom, top: left.y / zoom });
      }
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
    const takePlace = (message: Extract<FrameMessage, { readonly kind: "place" }>): void => {
      if (pendingRestoreId !== undefined) {
        if (message.restoreId === pendingRestoreId) {
          if (message.height === 0) {
            retryRestoreOnLayout = true;
            return;
          }
          pendingRestoreId = undefined;
        } else {
          if (retryRestoreOnLayout && (message.height ?? 0) > 0) {
            postScrollRestore();
          }
          return;
        }
      }
      scrolled.current = { x: message.scrollLeft, y: message.scrollTop };
      desk.rememberScroll(uri, "page", { top: message.scrollTop, left: message.scrollLeft });
      setShift(scrolled.current);
      desk.panes.moved();
    };
    const takeMessage = (message: FrameMessage): void => {
      switch (message.kind) {
        case "place":
          takePlace(message);
          return;
        case "zoom":
          if (frame.current?.matches(":hover")) {
            zoom(message);
          }
          return;
        case "wheel":
          if (frame.current?.matches(":hover")) {
            scroll(message.deltaX, message.deltaY);
          }
          return;
        case "pull":
          if (frame.current?.matches(":hover")) {
            desk.stage.pullUp(uri, message, performance.now());
          }
          return;
        case "boxes":
          setBoxes(new Map(message.boxes.map(({ path, ...box }) => [path, box])));
          return;
        case "described":
          waitingForDescription.current.get(message.id)?.(message);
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
      isFrameLoaded = true;
      postScrollRestore();
    };
    const onWheel = (event: WheelEvent): void => {
      const isAcross = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const movesPage = !isAcross || desk.stage.view.get().closeUp !== undefined;
      if (!event.ctrlKey && !event.metaKey && movesPage) {
        event.preventDefault();
        scroll(isAcross ? event.deltaX || event.deltaY : 0, isAcross ? 0 : event.deltaY);
      }
    };
    restoreScroll.current = onLoad;
    window.addEventListener("message", onMessage);
    surface.addEventListener("wheel", onWheel, { passive: false });
    const observer = new ResizeObserver(() => {
      setWidth(element.offsetWidth);
      if (pendingRestoreId !== undefined) {
        postScrollRestore();
      }
    });
    observer.observe(element);
    const removePane = desk.panes.add(pane);
    const stopDrawing = bindDrawing({ desk, pane, surface, describe });
    return () => {
      if (pendingRestoreId === undefined) {
        desk.rememberScroll(uri, "page", { top: scrolled.current.y, left: scrolled.current.x });
      }
      restoreScroll.current = undefined;
      observer.disconnect();
      window.removeEventListener("message", onMessage);
      surface.removeEventListener("wheel", onWheel);
      stopDrawing();
      removePane();
    };
  }, [desk, uri]);

  return (
    <div
      ref={holder}
      className="page-pane frame-pane"
      data-pane="page"
      data-frame-loading={isFrameLoading || undefined}
    >
      {url !== undefined && (
        <iframe
          key={url}
          ref={frame}
          title={fileNameOf(uri)}
          src={url}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          onLoad={(event) => {
            if (event.currentTarget === frame.current) {
              restoreScroll.current?.();
              tellPage();
              setLoadedUrl(url);
            }
          }}
          onError={(event) => {
            if (event.currentTarget === frame.current) {
              setLoadedUrl(url);
            }
          }}
        />
      )}
      <div ref={glass} className="frame-glass" data-marking={isMarking || undefined}>
        <div style={{ transform: `translate(${-shift.x}px, ${-shift.y}px)` }}>
          <MarkLayer uri={uri} space="page" width={width} place={place} />
        </div>
      </div>
    </div>
  );
}
