import type { DocumentUri } from "@irudd-text/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useArrangement, useDesk, useStage, useText } from "../app/desk-context.ts";
import { MarkLayer } from "../glass/MarkLayer.tsx";
import type { PageLinks } from "../preview/InlineContent.tsx";
import { isLinkToFile } from "../preview/links.ts";
import { MarkdownPage } from "../preview/MarkdownPage.tsx";
import { usePageLinks, useScrolledPane } from "../preview/use-scrolled-pane.ts";
import { decoded, fileNameOf } from "../shared/file-names.ts";
import { useStore } from "../shared/store.ts";
import { ChangeView } from "./ChangeView.tsx";
import { DrawingView } from "./DrawingView.tsx";
import { CallsView, PiecesView } from "./PiecesView.tsx";
import { Rail } from "./Rail.tsx";
import { ValuesView } from "./ValuesView.tsx";
import type { PlayedWalk, StepNow } from "./walk-player.ts";
import type { PlaceInCode } from "./walk.ts";

const LINES_IN_LINK = /^([^#]+)(?:#(?:L([1-9]\d*)(?:-L?(\d+))?|.*))?$/;
const STEP_IN_LINK = /^#step-(.+)$/;
const HALF_WINDOW = { part: 0.5, mostMessages: 6 };
const WHOLE_WINDOW = { part: 0.62, mostMessages: 10 };
const SMALLEST_DRAWING = 200;
const PAGE_EDGES = 72;
const WIDE_ENOUGH_FOR_TWO = 860;
const DRAWINGS_GAP = 34;

function placeInLink(href: string): PlaceInCode | undefined {
  const [, file, line = 1, endLine = line] = LINES_IN_LINK.exec(href) ?? [];
  if (!file || !isLinkToFile(file)) {
    return undefined;
  }
  return {
    file: decoded(file),
    line: Number(line),
    endLine: Math.max(Number(line), Number(endLine)),
    now: undefined,
    quote: undefined,
  };
}

function useWalkLinks(uri: DocumentUri, page: PageLinks): PageLinks {
  const { walks } = useDesk();
  return useMemo(
    () => ({
      pictureUrl: page.pictureUrl,
      follow: (href) => {
        const [, stepId] = STEP_IN_LINK.exec(href) ?? [];
        const place = placeInLink(href);
        if (stepId !== undefined) {
          walks.go(uri, decoded(stepId));
        } else if (place) {
          walks.lookAt(uri, place);
        } else {
          page.follow(href);
        }
      },
    }),
    [page, uri, walks],
  );
}

function PlaceChip({
  uri,
  code,
}: {
  readonly uri: DocumentUri;
  readonly code: PlaceInCode;
}): ReactNode {
  const { walks, surfaces } = useDesk();
  const codeUri = walks.codeUriOf(uri, code.file);
  useText(codeUri);
  const found = surfaces.at(codeUri) && walks.lightOn(codeUri);
  const line = found?.now ?? found?.line ?? code.now ?? code.line;
  return (
    <button
      type="button"
      className="walk-place"
      data-walk-place
      title="Show these lines"
      onClick={() => walks.lookAt(uri, undefined)}
    >
      {code.file}:{line}
      {found?.isSame === false && <em>changed since</em>}
    </button>
  );
}

function StepView({
  uri,
  now,
  played,
  links,
  room,
}: {
  readonly uri: DocumentUri;
  readonly now: StepNow;
  readonly played: PlayedWalk;
  readonly links: PageLinks;
  readonly room: { readonly width: number; readonly height: number };
}): ReactNode {
  const { walks } = useDesk();
  const { step, walk, index } = now;
  const { cameFrom, lookingAt } = played;
  const before = walk.steps[index - 1]?.values;
  const width = Math.max(1, room.width - PAGE_EDGES);
  const { part, mostMessages } = step.isAlone ? WHOLE_WINDOW : HALF_WINDOW;
  const height = Math.max(SMALLEST_DRAWING, room.height * part);
  const { drawings } = step;
  const isBeside = drawings.length === 2 && width >= WIDE_ENOUGH_FOR_TWO;
  return (
    <article className="walk-step">
      <div className="walk-top">
        <h1 key={step.id}>{step.title}</h1>
        <p>
          {cameFrom && (
            <button type="button" className="walk-aside" onClick={() => walks.goBack(uri)}>
              Back to “{cameFrom.title}”
            </button>
          )}
          {step.code && <PlaceChip uri={uri} code={step.code} />}
          {lookingAt && (
            <button
              type="button"
              className="walk-aside"
              onClick={() => walks.lookAt(uri, undefined)}
            >
              Leave {fileNameOf(walks.codeUriOf(uri, lookingAt.file))}
            </button>
          )}
          {walk.recorded && Object.keys(step.values).length > 0 && (
            <span title={`${walk.recorded.script} ${walk.recorded.commit ?? ""}`}>
              Recorded from a real run
            </span>
          )}
        </p>
      </div>
      {drawings.length > 0 && (
        <div className="walk-drawings" data-beside={isBeside || undefined}>
          {drawings.map((drawing, number) => (
            <DrawingView
              key={`${drawing.kind} ${number}`}
              drawing={drawing}
              room={
                isBeside
                  ? { width: (width - DRAWINGS_GAP) / drawings.length, height, mostMessages }
                  : { width, height: height / drawings.length, mostMessages }
              }
              pictureUrl={links.pictureUrl}
              onOpen={(file, line = 1) =>
                walks.lookAt(uri, { file, line, endLine: line, now: undefined, quote: undefined })
              }
            />
          ))}
        </div>
      )}
      <div key={step.id} className="walk-words">
        {step.words !== "" && <MarkdownPage markdown={step.words} links={links} />}
        {step.change && <ChangeView change={step.change} />}
        <PiecesView uri={uri} pieces={step.pieces} />
        <CallsView uri={uri} calls={step.calls} />
      </div>
      <ValuesView uri={uri} values={step.values} before={before} />
    </article>
  );
}

function ProblemsView({ problems }: { readonly problems: readonly string[] }): ReactNode {
  return (
    <div className="walk-problems">
      <h1>This walk cannot be played yet</h1>
      <ul>
        {problems.map((problem) => (
          <li key={problem}>{problem}</li>
        ))}
      </ul>
    </div>
  );
}

export function WalkPage({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const desk = useDesk();
  const { walks } = desk;
  useText(uri);
  const played = useStore(walks.played, () => walks.playOf(uri));
  const reading = walks.readingOf(uri);
  const now = walks.now(uri);

  const steps = useMemo(
    () => ({
      stepNow: () => walks.now(uri)?.step.id ?? "",
      nameUnder: () => walks.now(uri)?.step.title ?? "",
    }),
    [uri, walks],
  );
  const { scroller, content, width, place } = useScrolledPane(uri, undefined, steps);
  const links = useWalkLinks(uri, usePageLinks(uri, scroller));
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) {
      return undefined;
    }
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller]);

  const stepId = now?.step.id;
  const placeToShow = JSON.stringify([now?.step.code, now?.step.isAlone]);
  const isInWindow = useArrangement(({ shown }) => shown.includes(uri));
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const codeShownFor = useRef<string>(undefined);
  const scrolledFor = useRef<string>(undefined);
  useEffect(() => {
    if (stepId !== undefined && scrolledFor.current !== stepId) {
      scrolledFor.current = stepId;
      scroller.current?.scrollTo({ top: 0 });
    }
  }, [scroller, stepId]);
  useEffect(() => {
    if (!isInWindow) {
      codeShownFor.current = undefined;
    } else if (!isStashOpen && stepId !== undefined) {
      const wanted = `${stepId} ${placeToShow}`;
      if (codeShownFor.current !== wanted) {
        codeShownFor.current = wanted;
        void walks.showCode(uri);
      }
    }
  }, [isInWindow, isStashOpen, placeToShow, stepId, uri, walks]);

  const onKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      const isInField =
        event.target instanceof HTMLElement && event.target.closest("input, textarea");
      const way = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : undefined;
      if (way !== undefined && !isInField && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        walks.move(uri, way);
      }
    },
    [uri, walks],
  );

  return (
    <div className="walk" onKeyDown={onKeyDown}>
      <div ref={scroller} className="page-pane" data-pane="page" data-scrolls tabIndex={0}>
        <div ref={content} className="page-content">
          {now && (
            <StepView uri={uri} now={now} played={played} links={links} room={{ width, height }} />
          )}
          {reading?.problems && <ProblemsView problems={reading.problems} />}
          <MarkLayer uri={uri} space="page" width={width} place={place} />
        </div>
      </div>
      {now && (
        <Rail
          uri={uri}
          walk={now.walk}
          step={now.step}
          played={played}
          isShown={isInWindow && !isStashOpen}
        />
      )}
    </div>
  );
}
