import { drawnScaleOf } from "@irudd-text/editor-view";
import type { Mark, Point } from "@irudd-text/authority";
import { linesOfAnchor, type DocumentUri } from "@irudd-text/core";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDesk } from "../app/desk-context.ts";
import { bindDrawing, type AboutDrawing } from "../glass/drawing.ts";
import { placeInBox, placeShape, type PlacedMark } from "../glass/mark-geometry.ts";
import type { Pane } from "../glass/panes.ts";
import type { Box } from "../sheets/window-layout.ts";
import { PAGE_WIDTH } from "../sheets/window-layout.ts";
import type { PageLinks } from "./InlineContent.tsx";
import { isLinkToFile, whereLinkGoes } from "./links.ts";
import { usePreviewUrl } from "./use-preview-url.ts";

type PlaceMark = (mark: Mark) => PlacedMark | undefined;

function boxOf(picture: HTMLImageElement): Box {
  const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = picture;
  return { left, top, width, height };
}

function blockElements(content: HTMLElement): readonly HTMLElement[] {
  return [...content.querySelectorAll<HTMLElement>("[data-line]")];
}

function topInside(content: HTMLElement, element: HTMLElement): number {
  const distance = element.getBoundingClientRect().top - content.getBoundingClientRect().top;
  return distance / drawnScaleOf(content);
}

function blockAtLine(content: HTMLElement, line: number): HTMLElement | undefined {
  return blockElements(content).findLast((element) => Number(element.dataset["line"]) <= line);
}

interface BlockSpan {
  readonly top: number;
  readonly height: number;
  readonly line: number;
  readonly lineCount: number;
}

function spansOfBlocks(content: HTMLElement): readonly BlockSpan[] {
  return blockElements(content).map((element) => {
    const line = Number(element.dataset["line"]);
    return {
      top: topInside(content, element),
      height: Math.max(1, element.offsetHeight),
      line,
      lineCount: Number(element.dataset["endLine"]) - line + 1,
    };
  });
}

function lineAtHeight(content: HTMLElement, height: number): number {
  const block = spansOfBlocks(content).findLast((span) => span.top <= height);
  return block
    ? block.line + Math.min(1, (height - block.top) / block.height) * block.lineCount
    : 1;
}

function heightOfLine(content: HTMLElement, line: number): number {
  const block = spansOfBlocks(content).findLast((span) => span.line <= line);
  return block ? block.top + Math.min(1, (line - block.line) / block.lineCount) * block.height : 0;
}

function describeOnPage(content: HTMLElement, points: readonly Point[]): AboutDrawing {
  const top = Math.min(...points.map((point) => point.y));
  const bottom = Math.max(...points.map((point) => point.y));
  const touched = blockElements(content).filter((element) => {
    const elementTop = topInside(content, element);
    return elementTop <= bottom && elementTop + element.offsetHeight >= top;
  });
  const innermost = touched.filter(
    (element) => !touched.some((other) => other !== element && element.contains(other)),
  );
  const first = innermost[0];
  const last = innermost.at(-1);
  if (!first || !last) {
    return {};
  }
  const from = Number(first.dataset["line"]);
  const block = blockAtLine(content, from) ?? first;
  return {
    sourceLines: { from, to: Number(last.dataset["endLine"]) },
    blockTop: topInside(content, block),
    pageWidth: content.offsetWidth,
  };
}

export interface PageOfSteps {
  readonly stepNow: () => string;
  readonly nameUnder: (points: readonly Point[]) => string;
}

function squareOf(content: HTMLElement): Box {
  return { left: 0, top: 0, width: content.offsetWidth, height: content.offsetWidth };
}

export function useScrolledPane(
  uri: DocumentUri,
  picture?: React.RefObject<HTMLImageElement | null>,
  steps?: PageOfSteps,
): {
  readonly scroller: React.RefObject<HTMLDivElement | null>;
  readonly content: React.RefObject<HTMLDivElement | null>;
  readonly width: number;
  readonly place: PlaceMark;
} {
  const desk = useDesk();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [, setLayouts] = useState(0);

  const pane = useMemo((): Omit<Pane, "element"> => {
    const topOfOffset = (offset: number): number | undefined => {
      const text = desk.surfaces.at(uri)?.grid().text;
      const line = text && linesOfAnchor(text, { from: offset, to: offset }).startLine;
      const block = content.current && line ? blockAtLine(content.current, line) : undefined;
      return block && content.current ? topInside(content.current, block) : undefined;
    };
    return {
      uri,
      space: "page",
      origin: () => {
        const bounds = content.current?.getBoundingClientRect();
        return { x: bounds?.left ?? 0, y: bounds?.top ?? 0 };
      },
      scrollTop: () => scroller.current?.scrollTop ?? 0,
      scrollTo: (top) => {
        scroller.current?.scrollTo({ top });
      },
      grid: () => desk.surfaces.at(uri)?.grid(),
      topOfOffset,
      lineAtTop: () =>
        content.current && scroller.current
          ? lineAtHeight(content.current, scroller.current.scrollTop)
          : undefined,
      topOfLine: (line) => (content.current && line > 1 ? heightOfLine(content.current, line) : 0),
      place: (mark) => {
        if (picture) {
          const { current } = picture;
          return current?.offsetHeight ? placeInBox(mark, boxOf(current)) : undefined;
        }
        if (steps) {
          const isOnThisStep = mark.elementPath === steps.stepNow();
          return isOnThisStep && content.current
            ? placeInBox(mark, squareOf(content.current))
            : undefined;
        }
        const top = mark.anchor ? (topOfOffset(mark.anchor.from) ?? 0) : 0;
        const width = mark.anchor ? (content.current?.offsetWidth ?? PAGE_WIDTH) : PAGE_WIDTH;
        return placeShape(
          mark.kind,
          mark.points.map((point) => ({ x: (point.x * width) / PAGE_WIDTH, y: point.y + top })),
        );
      },
    };
  }, [desk, picture, steps, uri]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) {
      return undefined;
    }
    const whole: Pane = { ...pane, element };
    const removePane = desk.panes.add(whole);
    const stopDrawing = bindDrawing({
      desk,
      pane: whole,
      surface: element,
      describe: (points) => {
        if (picture?.current) {
          return Promise.resolve({ box: boxOf(picture.current) });
        }
        if (steps && content.current) {
          return Promise.resolve({
            box: squareOf(content.current),
            element: steps.nameUnder(points),
            elementPath: steps.stepNow(),
          });
        }
        return Promise.resolve(content.current ? describeOnPage(content.current, points) : {});
      },
    });
    element.addEventListener("scroll", desk.panes.moved, { passive: true });
    return () => {
      element.removeEventListener("scroll", desk.panes.moved);
      stopDrawing();
      removePane();
    };
  }, [desk, pane, picture, steps]);

  useLayoutEffect(() => {
    const element = content.current;
    if (!element) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      setWidth(element.offsetWidth);
      setLayouts((count) => count + 1);
      desk.panes.moved();
    });
    observer.observe(element);
    if (picture?.current) {
      observer.observe(picture.current);
    }
    return () => {
      observer.disconnect();
    };
  }, [desk, picture]);

  return { scroller, content, width, place: pane.place };
}

export function usePageLinks(
  uri: DocumentUri,
  scroller: React.RefObject<HTMLElement | null>,
): PageLinks {
  const desk = useDesk();
  const previewUrl = usePreviewUrl(uri);
  return useMemo(
    () => ({
      pictureUrl: (source) => {
        if (/^data:image\//i.test(source)) {
          return source;
        }
        return previewUrl !== undefined && isLinkToFile(source)
          ? new URL(source, previewUrl).href
          : undefined;
      },
      follow: (href) => {
        const target = whereLinkGoes(href, uri);
        if (target?.heading !== undefined) {
          scroller.current
            ?.querySelector(`[data-heading="${CSS.escape(target.heading)}"]`)
            ?.scrollIntoView({ block: "start" });
        } else if (target?.address !== undefined) {
          desk.state.patch({ linkToConfirm: target.address });
        } else if (target?.fileUri !== undefined) {
          void desk.openUri(target.fileUri);
        }
      },
    }),
    [desk, previewUrl, scroller, uri],
  );
}
