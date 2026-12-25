import { linesOfAnchor } from "@irudd-text/core";
import type { Mark, Place, Point } from "@irudd-text/authority";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { DeskWindow } from "../app/desk-window.ts";
import { useArrangement, useDesk, useDeskState, useGlass } from "../app/desk-context.ts";
import { useStore } from "../shared/store.ts";
import { walkIn, type PlayedWalk } from "../walk/walk-player.ts";
import { arrowPath, type TextGrid } from "./mark-geometry.ts";
import { keepInside, toClientPoint, type Pane } from "./panes.ts";

const LONGEST_REACH_COLUMNS = 70;

interface PointerToShow {
  readonly key: string;
  readonly by: "you" | "agent";
  readonly isSent: boolean;
  readonly label: string | undefined;
  readonly fades?: boolean;
  readonly ends: (desk: DeskWindow) => readonly [Point, Point] | undefined;
}

function textPane(desk: DeskWindow, place: Pick<Place, "uri">): [Pane, TextGrid] | undefined {
  const pane = desk.stage.isReadable(place.uri) ? desk.panes.at(place.uri, "text") : undefined;
  const grid = pane?.grid();
  return pane && grid ? [pane, grid] : undefined;
}

function endsOfMark(desk: DeskWindow, mark: Mark): readonly [Point, Point] | undefined {
  const { head, anchor } = mark;
  const from = textPane(desk, mark);
  const to = head && textPane(desk, head);
  const [start, end] = mark.points;
  if (!from || !to || !head || !anchor || !start || !end) {
    return undefined;
  }
  const toClient = ([pane, grid]: [Pane, TextGrid], line: number, point: Point): Point =>
    keepInside(
      pane.element,
      toClientPoint(pane, {
        x: grid.textLeft + point.x * grid.columnWidth,
        y: (line - 1 + point.y) * grid.lineHeight,
      }),
    );
  return [
    toClient(from, linesOfAnchor(from[1].text, anchor).startLine, start),
    toClient(to, linesOfAnchor(to[1].text, head.anchor).startLine, end),
  ];
}

function edgeOfLine([pane, grid]: [Pane, TextGrid], lineNumber: number, isRight: boolean): Point {
  const { text } = grid.text.line(lineNumber);
  const columns = isRight
    ? Math.min(LONGEST_REACH_COLUMNS, text.trimEnd().length) + 1
    : Math.max(0, text.search(/\S/)) - 1;
  return keepInside(
    pane.element,
    toClientPoint(pane, {
      x: grid.textLeft + columns * grid.columnWidth,
      y: (lineNumber - 0.5) * grid.lineHeight,
    }),
  );
}

function endsOfPlaces(
  desk: DeskWindow,
  from: Place,
  to: Place,
): readonly [Point, Point] | undefined {
  const start = textPane(desk, from);
  const end = textPane(desk, to);
  if (!start || !end) {
    return undefined;
  }
  const goesRight =
    start[0].element.getBoundingClientRect().left <= end[0].element.getBoundingClientRect().left;
  const edgeOf = (text: [Pane, TextGrid], place: Place, isRight: boolean): Point =>
    edgeOfLine(text, linesOfAnchor(text[1].text, place.anchor).startLine, isRight);
  return [edgeOf(start, from, goesRight), edgeOf(end, to, !goesRight)];
}

function placeOfWalk(desk: DeskWindow): DOMRect | undefined {
  const walkUri = desk.walks.shownWalk();
  const page = walkUri && desk.stage.isReadable(walkUri) && desk.panes.at(walkUri, "page");
  if (!page) {
    return undefined;
  }
  const bounds = page.element.getBoundingClientRect();
  const place = page.element.querySelector("[data-walk-place]")?.getBoundingClientRect();
  const isInView = place && place.bottom > bounds.top && place.top < bounds.bottom;
  return isInView ? place : undefined;
}

function endsOfWalk(desk: DeskWindow): readonly [Point, Point] | undefined {
  const { walks } = desk;
  const place = placeOfWalk(desk);
  const codeUri = place && desk.arrangement.get().shown.find((uri) => walks.lightOn(uri));
  const light = codeUri && walks.lightOn(codeUri);
  const text = codeUri && textPane(desk, { uri: codeUri });
  if (!place || !light || !text) {
    return undefined;
  }
  const isPageRight = place.left > text[0].element.getBoundingClientRect().left;
  return [
    { x: isPageRight ? place.left : place.right, y: place.top + place.height / 2 },
    edgeOfLine(text, light.now ?? light.line, isPageRight),
  ];
}

function curvedArrow(from: Point, to: Point): string {
  const bend = Math.max(40, Math.abs(to.x - from.x) / 2) * (to.x >= from.x ? 1 : -1);
  const beforeEnd = { x: to.x - bend * 0.05, y: to.y };
  const head = arrowPath(beforeEnd, to).replace(/^M[^M]*/, "");
  return `M${from.x},${from.y}C${from.x + bend},${from.y} ${to.x - bend},${to.y} ${to.x},${to.y}${head}`;
}

function placeInWalk({ stepId = "", lookingAt }: Partial<PlayedWalk> = {}): string {
  return lookingAt ? `${stepId} ${lookingAt.file}:${lookingAt.line}` : stepId;
}

export function Pointers(): ReactNode {
  const desk = useDesk();
  const drafts = useGlass((state) => state.drafts);
  const questions = useGlass((state) => state.questions);
  const scene = useDeskState((state) => state.shownScene);
  const played = useStore(desk.walks.played, (all) => all);
  const walkUri = useArrangement(walkIn);
  const layer = useRef<SVGSVGElement>(null);

  const ofMark =
    (isSent: boolean) =>
    (mark: Mark): PointerToShow[] =>
      mark.head
        ? [
            {
              key: mark.markId,
              by: "you",
              isSent,
              label: undefined,
              ends: () => endsOfMark(desk, mark),
            },
          ]
        : [];
  const pointers: readonly PointerToShow[] = [
    ...drafts.flatMap(ofMark(false)),
    ...questions.flatMap((question) => question.marks).flatMap(ofMark(true)),
    ...(scene?.pointers ?? []).map((pointer, index): PointerToShow => ({
      key: `scene-${index}`,
      by: "agent",
      isSent: false,
      label: pointer.label,
      ends: () => endsOfPlaces(desk, pointer.from, pointer.to),
    })),
    ...(walkUri === undefined
      ? []
      : [
          {
            key: `walk ${walkUri} ${placeInWalk(played.get(walkUri))}`,
            fades: true,
            by: "agent" as const,
            isSent: false,
            label: undefined,
            ends: endsOfWalk,
          },
        ]),
  ];
  const shown = useRef(pointers);
  shown.current = pointers;

  useLayoutEffect(() => {
    const place = (): void => {
      const element = layer.current;
      if (!element || shown.current.length === 0) {
        return;
      }
      const { left, top } = element.getBoundingClientRect();
      for (const [index, pointer] of shown.current.entries()) {
        const group = element.querySelector(`[data-pointer="${index}"]`);
        const ends = pointer.ends(desk);
        group?.toggleAttribute("hidden", ends === undefined);
        if (!group || !ends) {
          continue;
        }
        const [from, to] = ends.map((point) => ({ x: point.x - left, y: point.y - top }));
        if (from && to) {
          group.querySelector("path")?.setAttribute("d", curvedArrow(from, to));
          const label = group.querySelector("text");
          label?.setAttribute("x", String((from.x + to.x) / 2));
          label?.setAttribute("y", String((from.y + to.y) / 2 - 8));
        }
      }
    };
    place();
    const stopListening = [desk.stage.onFrame(place), desk.panes.onMoved(place)];
    return () => {
      stopListening.forEach((stop) => stop());
    };
  }, [desk, drafts, played, questions, scene, walkUri]);

  return (
    <svg ref={layer} className="pointers" aria-hidden="true">
      {pointers.map((pointer, index) => (
        <g
          key={pointer.key}
          data-pointer={index}
          data-by={pointer.by}
          data-fades={pointer.fades || undefined}
        >
          <path className="ink" data-kind="arrow" data-sent={pointer.isSent || undefined} />
          {pointer.label && <text textAnchor="middle">{pointer.label}</text>}
        </g>
      ))}
      <path className="ink" data-live-ink="" />
    </svg>
  );
}
