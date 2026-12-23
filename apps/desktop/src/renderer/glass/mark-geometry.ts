import type { Anchor, Mark, Point } from "@irudd-text/authority";
import { uriAfterMove, type ChangeSet, type FileMove, type Text } from "@irudd-text/core";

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

export function lineOfAnchor(text: Text, anchor: Anchor): number {
  return text.lineAt(Math.max(0, Math.min(text.length, anchor.from))).number;
}

export function lastLineOfAnchor(text: Text, anchor: Anchor): number {
  return text.lineAt(Math.max(0, Math.min(text.length, anchor.to))).number;
}

function linesAsAnchor(text: Text, first: number, last: number): Anchor {
  const clamp = (line: number): number => Math.max(1, Math.min(text.lines, line));
  return { from: text.line(clamp(first)).from, to: text.line(clamp(last)).to };
}

export function anchorAt(grid: TextGrid, y: number): Anchor {
  const line = Math.floor(y / grid.lineHeight) + 1;
  return linesAsAnchor(grid.text, line, line);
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
  const anchor = linesAsAnchor(grid.text, firstLine, lastLine);
  const anchorTop = (lineOfAnchor(grid.text, anchor) - 1) * grid.lineHeight;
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
  const firstLine = lineOfAnchor(text, mark.anchor);
  const points = mark.points.map((point) => fromTextPoint(grid, firstLine, point));
  if (mark.kind !== "box") {
    return points;
  }
  const { left, right } = boundsOf(points);
  const lastLine = Math.max(firstLine, lastLineOfAnchor(text, mark.anchor));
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

export function followText(anchor: Anchor, change: ChangeSet): Anchor {
  const clamp = (offset: number): number => Math.max(0, Math.min(change.baseLength, offset));
  const from = change.mapPos(clamp(anchor.from), 1);
  return { from, to: Math.max(from, change.mapPos(clamp(anchor.to), -1)) };
}

export function markFollowing(mark: Mark, uri: string, change: ChangeSet): Mark {
  const movesHead = mark.head?.uri === uri;
  const movesMark = mark.uri === uri && mark.anchor !== undefined;
  if (!movesHead && !movesMark) {
    return mark;
  }
  return {
    ...mark,
    ...(movesMark && mark.anchor ? { anchor: followText(mark.anchor, change) } : {}),
    ...(movesHead && mark.head
      ? { head: { ...mark.head, anchor: followText(mark.head.anchor, change) } }
      : {}),
  };
}

export function markAfterMove(mark: Mark, move: FileMove): Mark {
  return {
    ...mark,
    uri: uriAfterMove(mark.uri, move),
    ...(mark.head ? { head: { ...mark.head, uri: uriAfterMove(mark.head.uri, move) } } : {}),
  };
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
