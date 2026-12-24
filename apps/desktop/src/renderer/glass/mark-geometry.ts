import type { Anchor, Mark, Point } from "@irudd-text/authority";
import { anchorForLines, linesOfAnchor, type Text } from "@irudd-text/core";
import type { Box } from "../sheets/window-layout.ts";

export type MarkTool = "box" | "line" | "arrow" | "text";

const BOX_PADDING = 5;
const BOX_CORNER = 6;
const ARROW_HEAD_LENGTH = 15;
const ARROW_HEAD_ANGLE = 0.5;
const SMALLEST_MARK = 8;
const SMALLEST_LINE_STEP = 3;

export interface TextGrid {
  readonly text: Text;
  readonly lineHeight: number;
  readonly columnWidth: number;
  readonly textLeft: number;
}

export interface PlacedMark {
  readonly path: string;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly start: Point;
}

export function anchorAt(grid: TextGrid, y: number): Anchor {
  const line = Math.floor(y / grid.lineHeight) + 1;
  return anchorForLines(grid.text, line, line);
}

function boundsOf(points: readonly Point[]): Omit<PlacedMark, "path"> {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
    start: points[0] ?? { x: 0, y: 0 },
  };
}

export function isLargeEnough(tool: MarkTool, points: readonly Point[]): boolean {
  if (tool === "text") {
    return points.length > 0;
  }
  const { left, right, top, bottom } = boundsOf(points);
  return points.length > 1 && Math.max(right - left, bottom - top) >= SMALLEST_MARK;
}

export function withoutTinySteps(points: readonly Point[]): readonly Point[] {
  const kept: Point[] = [];
  for (const point of points) {
    const last = kept.at(-1);
    if (!last || Math.hypot(point.x - last.x, point.y - last.y) >= SMALLEST_LINE_STEP) {
      kept.push(point);
    }
  }
  return kept;
}

export function toTextPoints(
  grid: TextGrid,
  tool: MarkTool,
  points: readonly Point[],
): { readonly anchor: Anchor; readonly points: readonly Point[] } {
  const { top, bottom } = boundsOf(points);
  const highest = tool === "arrow" ? points[0]!.y : top;
  const lowest = tool === "arrow" || tool === "text" ? highest : bottom;
  const firstLine = Math.max(1, Math.floor(highest / grid.lineHeight) + 1);
  const lastLine = Math.max(firstLine, Math.floor(lowest / grid.lineHeight) + 1);
  const anchor = anchorForLines(grid.text, firstLine, lastLine);
  const anchorTop = (linesOfAnchor(grid.text, anchor).startLine - 1) * grid.lineHeight;
  return {
    anchor,
    points: points.map((point) => ({
      x: (point.x - grid.textLeft) / grid.columnWidth,
      y: (point.y - anchorTop) / grid.lineHeight,
    })),
  };
}

function fromTextPoint(grid: TextGrid, line: number, point: Point): Point {
  return {
    x: grid.textLeft + point.x * grid.columnWidth,
    y: (line - 1 + point.y) * grid.lineHeight,
  };
}

export function pointsToDraw(mark: Mark, grid: TextGrid | undefined): readonly Point[] {
  if (mark.space === "page" || !grid || !mark.anchor) {
    return mark.points;
  }
  const { text, lineHeight } = grid;
  const { startLine: firstLine, endLine: lastLine } = linesOfAnchor(text, mark.anchor);
  const points = mark.points.map((point) => fromTextPoint(grid, firstLine, point));
  if (mark.kind !== "box") {
    return points;
  }
  const { left, right } = boundsOf(points);
  return [
    { x: left, y: (firstLine - 1) * lineHeight },
    { x: right, y: lastLine * lineHeight },
  ];
}

function boxPath({ left, right, top, bottom }: Omit<PlacedMark, "path">): string {
  const x1 = left - BOX_PADDING;
  const x2 = right + BOX_PADDING;
  const y1 = top - 1;
  const y2 = bottom + 1;
  const corner = Math.min(BOX_CORNER, (x2 - x1) / 2, (y2 - y1) / 2);
  return [
    `M${x1 + corner},${y1}H${x2 - corner}q${corner},0 ${corner},${corner}`,
    `V${y2 - corner}q0,${corner} ${-corner},${corner}`,
    `H${x1 + corner}q${-corner},0 ${-corner},${-corner}`,
    `V${y1 + corner}q0,${-corner} ${corner},${-corner}Z`,
  ].join("");
}

export function arrowPath(from: Point, to: Point): string {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const wing = (turn: number): string =>
    `${to.x - ARROW_HEAD_LENGTH * Math.cos(angle + turn)},${to.y - ARROW_HEAD_LENGTH * Math.sin(angle + turn)}`;
  return `M${from.x},${from.y}L${to.x},${to.y}M${wing(ARROW_HEAD_ANGLE)}L${to.x},${to.y}L${wing(-ARROW_HEAD_ANGLE)}`;
}

export function placeShape(kind: MarkTool, points: readonly Point[]): PlacedMark {
  const bounds = boundsOf(points);
  const first = points[0]!;
  const last = points.at(-1)!;
  const paths: Readonly<Record<MarkTool, () => string>> = {
    box: () => boxPath(bounds),
    arrow: () => arrowPath(first, last),
    line: () => `M${points.map((point) => `${point.x},${point.y}`).join("L")}`,
    text: () => "",
  };
  return { ...bounds, path: paths[kind]() };
}

function pointInBox({ x, y }: Point, { left, top, width, height }: Box): Point {
  return { x: (x - left) / Math.max(1, width), y: (y - top) / Math.max(1, height) };
}

export function pointsInBox(points: readonly Point[], box: Box): readonly Point[] {
  return points.map((point) => pointInBox(point, box));
}

export function placeInBox(mark: Mark, { left, top, width, height }: Box): PlacedMark {
  const points = mark.points.map(({ x, y }) => ({ x: left + x * width, y: top + y * height }));
  return placeShape(mark.kind, points);
}

export interface NoteToPlace {
  readonly key: string;
  readonly wantedTop: number;
  readonly height: number;
}

export function stackNotes(
  notes: readonly NoteToPlace[],
  gap: number,
): ReadonlyMap<string, number> {
  const tops = new Map<string, number>();
  let nextFree = Number.NEGATIVE_INFINITY;
  for (const note of notes.toSorted((left, right) => left.wantedTop - right.wantedTop)) {
    const top = Math.max(nextFree, note.wantedTop);
    tops.set(note.key, top);
    nextFree = top + note.height + gap;
  }
  return tops;
}

export function boxAround(grid: TextGrid, selection: Anchor): readonly Point[] {
  const first = grid.text.lineAt(Math.min(selection.from, selection.to));
  const last = grid.text.lineAt(Math.max(selection.from, selection.to));
  const isOneLine = first.number === last.number && selection.from !== selection.to;
  let columns = 0;
  for (let line = first.number; line <= last.number; line++) {
    columns = Math.max(columns, grid.text.line(line).text.length);
  }
  const fromColumn = isOneLine ? Math.min(selection.from, selection.to) - first.from : 0;
  const toColumn = isOneLine ? Math.max(selection.from, selection.to) - first.from : columns;
  return [
    {
      x: grid.textLeft + (fromColumn - 0.5) * grid.columnWidth,
      y: (first.number - 1) * grid.lineHeight + 1,
    },
    {
      x: grid.textLeft + (Math.max(toColumn, fromColumn + 1) + 0.5) * grid.columnWidth,
      y: last.number * grid.lineHeight - 1,
    },
  ];
}
