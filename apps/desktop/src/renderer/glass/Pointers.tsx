import { linesOfAnchor } from "@irudd-text/core";
import type { Mark, Place, Point } from "@irudd-text/authority";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { DeskWindow } from "../app/desk-window.ts";
import { useDesk, useDeskState, useGlass } from "../app/desk-context.ts";
import { arrowPath, type TextGrid } from "./mark-geometry.ts";
import { keepInside, toClientPoint, type Pane } from "./panes.ts";

const LONGEST_REACH_COLUMNS = 70;

interface PointerToShow {
  readonly key: string;
  readonly by: "you" | "agent";
  readonly isSent: boolean;
  readonly label: string | undefined;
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
  const edgeOf = ([pane, grid]: [Pane, TextGrid], place: Place, isRight: boolean): Point => {
    const line = grid.text.line(linesOfAnchor(grid.text, place.anchor).startLine);
    const columns = isRight
      ? Math.min(LONGEST_REACH_COLUMNS, line.text.trimEnd().length) + 1
      : Math.max(0, line.text.search(/\S/)) - 1;
    return keepInside(
      pane.element,
      toClientPoint(pane, {
        x: grid.textLeft + columns * grid.columnWidth,
        y: (line.number - 0.5) * grid.lineHeight,
      }),
    );
  };
  return [edgeOf(start, from, goesRight), edgeOf(end, to, !goesRight)];
}

function curvedArrow(from: Point, to: Point): string {
  const bend = Math.max(40, Math.abs(to.x - from.x) / 2) * (to.x >= from.x ? 1 : -1);
  const beforeEnd = { x: to.x - bend * 0.05, y: to.y };
  const head = arrowPath(beforeEnd, to).replace(/^M[^M]*/, "");
  return `M${from.x},${from.y}C${from.x + bend},${from.y} ${to.x - bend},${to.y} ${to.x},${to.y}${head}`;
}

export function Pointers(): ReactNode {
  const desk = useDesk();
  const drafts = useGlass((state) => state.drafts);
  const questions = useGlass((state) => state.questions);
  const scene = useDeskState((state) => state.shownScene);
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
  }, [desk, drafts, questions, scene]);

  return (
    <svg ref={layer} className="pointers" aria-hidden="true">
      {pointers.map((pointer, index) => (
        <g key={pointer.key} data-pointer={index} data-by={pointer.by}>
          <path className="ink" data-kind="arrow" data-sent={pointer.isSent || undefined} />
          {pointer.label && <text textAnchor="middle">{pointer.label}</text>}
        </g>
      ))}
      <path className="ink" data-live-ink="" />
    </svg>
  );
}
