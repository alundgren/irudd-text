import type { NamedWidth, SheetView, SheetWidth } from "@irudd-text/authority";

export const SHEET_GAP = 24;
export const SIDE_ROOM = 36;
export const ROOM_ABOVE = 10;
export const NOTES_WIDTH = 340;
export const PAGE_WIDTH = 780;
export const HEADER_HEIGHT = 44;
export const FAR_ZOOM = 0.5;
export const LARGEST_ZOOM = 3;

const SMALLEST_ZOOM = 0.12;
const ROOM_BELOW = 10;
const NARROWEST_SHEET = 260;
const WIDEST_SHEET = 6_000;
const NARROWEST_FIT = 320;
const NARROWEST_NORMAL = 640;
const WIDEST_NORMAL = 920;
const NORMAL_TEXT_BESIDE_PAGE = 600;
const NARROWEST_BESIDE_NOTES = 340;
const TEXT_EDGE_COLUMNS = 13;
const USUAL_PART_OF_LINES = 0.95;
const FREAK_LINE = 1.5;

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface SheetContent {
  readonly view: SheetView;
  readonly columns: number;
  readonly columnWidth: number;
  readonly hasNotes: boolean;
  readonly height: number;
  readonly width?: SheetWidth | undefined;
}

export interface SheetSize {
  readonly whole: number;
  readonly notes: number;
}

export function columnsToFit(lineLengths: readonly number[]): number {
  const lengths = lineLengths.filter((length) => length > 0).toSorted((a, b) => a - b);
  const longest = lengths.at(-1) ?? 0;
  const usual = lengths[Math.floor((lengths.length - 1) * USUAL_PART_OF_LINES)] ?? 0;
  return longest > usual * FREAK_LINE ? usual : longest;
}

function widthOfContent({ view, columns, columnWidth }: SheetContent): number {
  const text = Math.ceil((columns + TEXT_EDGE_COLUMNS) * columnWidth);
  const widths: Readonly<Record<SheetView, number>> = {
    text,
    both: text + PAGE_WIDTH,
    preview: PAGE_WIDTH,
  };
  return widths[view];
}

function normalWidth(content: SheetContent): number {
  const widths: Readonly<Record<SheetView, number>> = {
    text: Math.max(NARROWEST_NORMAL, Math.min(WIDEST_NORMAL, widthOfContent(content))),
    both: NORMAL_TEXT_BESIDE_PAGE + PAGE_WIDTH,
    preview: PAGE_WIDTH,
  };
  return widths[content.view];
}

export function widthsInWindow(windowWidth: number): Readonly<Record<Share, number>> {
  const window = Math.max(NARROWEST_SHEET, windowWidth - 2 * SIDE_ROOM);
  const third = (window - 2 * SHEET_GAP) / 3;
  return {
    third: Math.floor(third),
    half: Math.floor((window - SHEET_GAP) / 2),
    twoThirds: Math.floor(2 * third + SHEET_GAP),
    window,
  };
}

export type Share = Exclude<NamedWidth, "fit">;

export function widthOfSheet(content: SheetContent, windowWidth: number): number {
  const shares = widthsInWindow(windowWidth);
  const { width } = content;
  if (typeof width === "number") {
    return Math.round(Math.max(NARROWEST_SHEET, Math.min(WIDEST_SHEET, width)));
  }
  if (width === undefined) {
    return Math.min(shares.window, normalWidth(content));
  }
  return width === "fit"
    ? Math.min(shares.window, Math.max(NARROWEST_FIT, widthOfContent(content)))
    : Math.max(NARROWEST_SHEET, shares[width]);
}

export function sizeOfSheet(content: SheetContent, windowWidth: number): SheetSize {
  const width = widthOfSheet(content, windowWidth);
  return content.hasNotes
    ? { whole: Math.max(NARROWEST_BESIDE_NOTES + NOTES_WIDTH, width), notes: NOTES_WIDTH }
    : { whole: width, notes: 0 };
}

export function sheetHeight(window: Size, zoom: number, contentHeight: number): number {
  const room = Math.max(120, window.height - ROOM_ABOVE - ROOM_BELOW);
  return Math.min(room, Math.max(room * zoom, contentHeight * zoom + HEADER_HEIGHT));
}

export function zoomShowingAll(widths: readonly number[], windowWidth: number): number {
  const gaps = Math.max(0, widths.length - 1) * SHEET_GAP;
  const whole = widths.reduce((sum, width) => sum + width, 0);
  const fitting = (windowWidth - 2 * SIDE_ROOM - gaps) / Math.max(1, whole);
  return Math.max(SMALLEST_ZOOM, Math.min(1, fitting));
}
