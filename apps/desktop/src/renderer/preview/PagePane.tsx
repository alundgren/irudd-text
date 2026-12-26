import { drawnScaleOf } from "@irudd-text/editor-view";
import type { Mark, Point } from "@irudd-text/authority";
import { linesOfAnchor, type DocumentUri } from "@irudd-text/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDesk, useDeskState, useGlass } from "../app/desk-context.ts";
import { fileNameOf, previewKindOf } from "../shared/file-names.ts";
import { bindDrawing, type AboutDrawing } from "../glass/drawing.ts";
import { MarkLayer } from "../glass/MarkLayer.tsx";
import { placeInBox, placeShape, type PlacedMark } from "../glass/mark-geometry.ts";
import type { Pane } from "../glass/panes.ts";
import type { Box } from "../sheets/window-layout.ts";
import { PAGE_WIDTH } from "../sheets/window-layout.ts";
import { FramePage } from "./FramePage.tsx";
import type { PageLinks } from "./InlineContent.tsx";
import { MarkdownPage } from "./MarkdownPage.tsx";
import { isLinkToFile, whereLinkGoes } from "./links.ts";
import { usePreviewUrl, usePreviewUrlState } from "./use-preview-url.ts";
import { useTextAfterPaint } from "./use-text-after-paint.ts";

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

function useScrolledPane(
  uri: DocumentUri,
  hasMarks: boolean,
  picture?: React.RefObject<HTMLImageElement | null>,
): {
  readonly scroller: React.RefObject<HTMLDivElement | null>;
  readonly content: React.RefObject<HTMLDivElement | null>;
  readonly width: number;
  readonly place: PlaceMark;
} {
  const desk = useDesk();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const hasMarksRef = useRef(hasMarks);
  hasMarksRef.current = hasMarks;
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
      scrollLeft: () => scroller.current?.scrollLeft ?? 0,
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
        const top = mark.anchor ? (topOfOffset(mark.anchor.from) ?? 0) : 0;
        const width = mark.anchor ? (content.current?.offsetWidth ?? PAGE_WIDTH) : PAGE_WIDTH;
        return placeShape(
          mark.kind,
          mark.points.map((point) => ({ x: (point.x * width) / PAGE_WIDTH, y: point.y + top })),
        );
      },
    };
  }, [desk, picture, uri]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) {
      return undefined;
    }
    const saved = desk.scrollOf(uri, "page");
    element.scrollTop = saved.top;
    element.scrollLeft = saved.left;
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
        return Promise.resolve(content.current ? describeOnPage(content.current, points) : {});
      },
    });
    const saveScroll = (): void => {
      if (element.clientHeight > 0 || element.clientWidth > 0) {
        desk.rememberScroll(uri, "page", { top: element.scrollTop, left: element.scrollLeft });
      }
    };
    const onScroll = (): void => {
      saveScroll();
      desk.panes.moved();
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      saveScroll();
      element.removeEventListener("scroll", onScroll);
      stopDrawing();
      removePane();
    };
  }, [desk, pane, picture, uri]);

  useLayoutEffect(() => {
    if (hasMarks && content.current) {
      setWidth(content.current.offsetWidth);
    }
  }, [hasMarks]);

  useLayoutEffect(() => {
    const element = content.current;
    if (!element) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      if (hasMarksRef.current) {
        setWidth(element.offsetWidth);
        setLayouts((count) => count + 1);
      }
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

function usePageLinks(
  uri: DocumentUri,
  scroller: React.RefObject<HTMLElement | null>,
  needsPreviewUrl: boolean,
): PageLinks {
  const desk = useDesk();
  const previewUrl = usePreviewUrl(uri, needsPreviewUrl);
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

function MarkdownPane({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const hasMarks = useGlass(
    ({ drafts, questions }) =>
      drafts.some((mark) => mark.uri === uri && mark.space === "page") ||
      questions.some((question) =>
        question.marks.some((mark) => mark.uri === uri && mark.space === "page"),
      ),
  );
  const { scroller, content, width, place } = useScrolledPane(uri, hasMarks);
  const text = useTextAfterPaint(uri);
  const markdown = useMemo(() => text?.toString() ?? "", [text]);
  const hasImages = markdown.includes("![");
  const links = usePageLinks(uri, scroller, hasImages);
  const [, setLayouts] = useState(0);

  useEffect(() => {
    if (hasMarks) {
      setLayouts((count) => count + 1);
    }
  }, [hasMarks, markdown]);

  return (
    <div ref={scroller} className="page-pane" data-pane="page" data-scrolls tabIndex={0}>
      <div ref={content} className="page-content">
        <MarkdownPage markdown={markdown} links={links} />
        {hasMarks && <MarkLayer uri={uri} space="page" width={width} place={place} />}
      </div>
    </div>
  );
}

function PicturePane({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const { url, isResolving } = usePreviewUrlState(uri);
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const picture = useRef<HTMLImageElement>(null);
  const hasMarks = useGlass(
    ({ drafts, questions }) =>
      drafts.some((mark) => mark.uri === uri && mark.space === "page") ||
      questions.some((question) =>
        question.marks.some((mark) => mark.uri === uri && mark.space === "page"),
      ),
  );
  const { scroller, content, width, place } = useScrolledPane(uri, hasMarks, picture);
  const { stage } = useDesk();
  const isPictureLoading = isResolving || (url !== undefined && loadedUrl !== url);

  useEffect(() => {
    if (url !== undefined && picture.current?.complete) {
      setLoadedUrl(url);
    }
  }, [url]);

  return (
    <div
      ref={scroller}
      className="page-pane picture-pane"
      data-pane="page"
      data-frame-loading={isPictureLoading || undefined}
      data-scrolls
      data-grab
      tabIndex={0}
    >
      <div ref={content} className="page-content">
        {url !== undefined && (
          <img
            key={url}
            ref={picture}
            className="picture"
            src={url}
            alt={fileNameOf(uri)}
            draggable={false}
            onLoad={(event) => {
              if (event.currentTarget === picture.current) {
                setLoadedUrl(url);
                stage.wake();
              }
            }}
            onError={(event) => {
              if (event.currentTarget === picture.current) {
                setLoadedUrl(url);
              }
            }}
          />
        )}
        {hasMarks && <MarkLayer uri={uri} space="page" width={width} place={place} />}
      </div>
    </div>
  );
}

export function PagePane({ uri }: { readonly uri: DocumentUri }): ReactNode {
  useDeskState((state) => state.settings.textSize);
  switch (previewKindOf(uri)) {
    case "markdown":
      return <MarkdownPane uri={uri} />;
    case "picture":
      return <PicturePane uri={uri} />;
    case "page":
      return <FramePage uri={uri} />;
    case undefined:
      return null;
  }
}
