import { linesOfAnchor } from "@irudd-text/core";
import type { Mark, Point } from "@irudd-text/authority";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { DeskWindow } from "../app/desk-window.ts";
import { useDesk, useDrafts, useGlass } from "../app/desk-context.ts";
import { arrowPath, type TextGrid } from "./mark-geometry.ts";
import { keepInside, toClientPoint, type Pane } from "./panes.ts";

interface PointerToShow {
  readonly key: string;
  readonly isSent: boolean;
  readonly ends: (desk: DeskWindow) => readonly [Point, Point] | undefined;
}

function textPane(desk: DeskWindow, uri: Mark["uri"]): [Pane, TextGrid] | undefined {
  const pane = desk.stage.isReadable(uri) ? desk.panes.at(uri, "text") : undefined;
  const grid = pane?.grid();
  return pane && grid ? [pane, grid] : undefined;
}

function endsOfMark(desk: DeskWindow, mark: Mark): readonly [Point, Point] | undefined {
  const { head, anchor } = mark;
  const from = textPane(desk, mark.uri);
  const to = head && textPane(desk, head.uri);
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

function curvedArrow(from: Point, to: Point): string {
  const bend = Math.max(40, Math.abs(to.x - from.x) / 2) * (to.x >= from.x ? 1 : -1);
  const beforeEnd = { x: to.x - bend * 0.05, y: to.y };
  const head = arrowPath(beforeEnd, to).replace(/^M[^M]*/, "");
  return `M${from.x},${from.y}C${from.x + bend},${from.y} ${to.x - bend},${to.y} ${to.x},${to.y}${head}`;
}

export function Pointers(): ReactNode {
  const desk = useDesk();
  const drafts = useDrafts();
  const questions = useGlass((state) => state.questions);
  const layer = useRef<SVGSVGElement>(null);

  const ofMark =
    (isSent: boolean) =>
    (mark: Mark): PointerToShow[] =>
      mark.head
        ? [
            {
              key: mark.markId,
              isSent,
              ends: () => endsOfMark(desk, mark),
            },
          ]
        : [];
  const pointers: readonly PointerToShow[] = [
    ...drafts.flatMap(ofMark(false)),
    ...questions.flatMap((question) => question.marks).flatMap(ofMark(true)),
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
        }
      }
    };
    place();
    const stopListening = [desk.stage.onFrame(place), desk.panes.onMoved(place)];
    return () => {
      stopListening.forEach((stop) => stop());
    };
  }, [desk, drafts, questions]);

  return (
    <svg ref={layer} className="pointers" aria-hidden="true">
      {pointers.map((pointer, index) => (
        <g key={pointer.key} data-pointer={index}>
          <path className="ink" data-kind="arrow" data-sent={pointer.isSent || undefined} />
        </g>
      ))}
      <path className="ink" data-live-ink="" />
    </svg>
  );
}
