import type { SheetView, SheetWidth } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";

export const SHEET_GAP = 24;
export const PAIR_GAP = 14;
export const ROOM_ABOVE = 10;
export const SIDE_ROOM = ROOM_ABOVE;
export const PAGE_WIDTH = 780;
export const HEADER_HEIGHT = 44;
export const LARGEST_OVERVIEW_ZOOM = 0.4;
export const OVERVIEW_GAP = 34;
export const OVERVIEW_ROOM_ABOVE = 34;
export const OVERVIEW_SIDE_ROOM = 36;
export const SLIT = 16;

const ROOM_BELOW = 10;
const OVERVIEW_ROOM_BELOW = 30;
const SMALLEST_OVERVIEW_ZOOM = 0.17;
const NARROWEST_SHEET = 260;
const WIDEST_SHEET = 6_000;
const NARROWEST_NORMAL = 640;
const WIDEST_NORMAL = 920;
const NORMAL_TEXT_BESIDE_PAGE = 600;
const NARROWEST_BESIDE_NOTES = 340;
const WIDEST_NOTES = 340;
const NARROWEST_NOTES = 220;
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
  readonly paper: number;
  readonly notes: number;
}

export function columnsToFit(lineLengths: readonly number[]): number {
  const lengths = lineLengths.filter((length) => length > 0).toSorted((a, b) => a - b);
  const longest = lengths.at(-1) ?? 0;
  const usual = lengths[Math.floor((lengths.length - 1) * USUAL_PART_OF_LINES)] ?? 0;
  return longest > usual * FREAK_LINE ? usual : longest;
}

function normalWidth({ view, columns, columnWidth }: SheetContent): number {
  const text = Math.ceil((columns + TEXT_EDGE_COLUMNS) * columnWidth);
  const widths: Readonly<Record<SheetView, number>> = {
    text: Math.max(NARROWEST_NORMAL, Math.min(WIDEST_NORMAL, text)),
    both: NORMAL_TEXT_BESIDE_PAGE + PAGE_WIDTH,
    preview: PAGE_WIDTH,
  };
  return widths[view];
}

export type CatchingWidth = "half" | "normal" | "window";

export function fullWidth(windowWidth: number): number {
  return Math.max(NARROWEST_SHEET, windowWidth - 2 * SIDE_ROOM);
}

export function overviewRoom(windowWidth: number): number {
  return windowWidth - 2 * OVERVIEW_SIDE_ROOM;
}

export function catchingWidths(
  content: SheetContent,
  windowWidth: number,
): Readonly<Record<CatchingWidth, number>> {
  const window = fullWidth(windowWidth);
  return {
    half: Math.max(NARROWEST_SHEET, Math.floor((window - SHEET_GAP) / 2)),
    normal: Math.min(window, normalWidth(content)),
    window,
  };
}

export function sizeAlone(content: SheetContent, windowWidth: number): SheetSize {
  const { width = "normal", hasNotes } = content;
  const chosen =
    typeof width === "number"
      ? Math.round(Math.max(NARROWEST_SHEET, Math.min(WIDEST_SHEET, width)))
      : catchingWidths(content, windowWidth)[width];
  const whole = hasNotes ? Math.max(NARROWEST_BESIDE_NOTES + WIDEST_NOTES, chosen) : chosen;
  return withNotes(whole, hasNotes);
}

export function withNotes(whole: number, hasNotes: boolean): SheetSize {
  if (!hasNotes) {
    return { whole, paper: whole, notes: 0 };
  }
  const spare = whole - NARROWEST_BESIDE_NOTES;
  const notes = Math.max(NARROWEST_NOTES, Math.min(WIDEST_NOTES, spare));
  const paper = Math.max(whole - notes, Math.min(whole, NARROWEST_BESIDE_NOTES));
  return { whole, paper, notes };
}

export function shareWithin(share: number, windowWidth: number): number {
  const narrowest = NARROWEST_SHEET / (fullWidth(windowWidth) - PAIR_GAP);
  return narrowest >= 0.5 ? 0.5 : Math.max(narrowest, Math.min(1 - narrowest, share));
}

export function sizesOfPair(
  share: number,
  [left, right]: readonly [Pick<SheetContent, "hasNotes">, Pick<SheetContent, "hasNotes">],
  windowWidth: number,
): readonly [SheetSize, SheetSize] {
  const room = fullWidth(windowWidth) - PAIR_GAP;
  const wide = Math.round(room * shareWithin(share, windowWidth));
  return [withNotes(wide, left.hasNotes), withNotes(room - wide, right.hasNotes)];
}

export interface Measured {
  readonly uri: DocumentUri;
  readonly size: SheetSize;
}

export type MeasuredPlace = readonly Measured[];

export interface Spot {
  readonly left: number;
  readonly width: number;
}

export interface LaidOut {
  readonly places: readonly Spot[];
  readonly sheets: ReadonlyMap<DocumentUri, Spot>;
  readonly width: number;
}

export function layOut(
  places: readonly MeasuredPlace[],
  { zoom, gap }: { readonly zoom: number; readonly gap: number },
): LaidOut {
  const spots: Spot[] = [];
  const sheets = new Map<DocumentUri, Spot>();
  let left = 0;
  for (const place of places) {
    const start = left;
    for (const [index, { uri, size }] of place.entries()) {
      left += index > 0 ? PAIR_GAP * zoom : 0;
      sheets.set(uri, { left, width: size.whole * zoom });
      left += size.whole * zoom;
    }
    spots.push({ left: start, width: left - start });
    left += gap;
  }
  return { places: spots, sheets, width: Math.max(0, left - gap) };
}

export function widthOfPlace(place: MeasuredPlace): number {
  return (
    place.reduce((sum, { size }) => sum + size.whole, 0) + Math.max(0, place.length - 1) * PAIR_GAP
  );
}

export function overviewZoom(places: readonly MeasuredPlace[], windowWidth: number): number {
  const gaps = Math.max(0, places.length - 1) * OVERVIEW_GAP;
  const sheets = places.reduce((sum, place) => sum + widthOfPlace(place), 0);
  const fitting = (overviewRoom(windowWidth) - gaps) / Math.max(1, sheets);
  return Math.max(SMALLEST_OVERVIEW_ZOOM, Math.min(LARGEST_OVERVIEW_ZOOM, fitting));
}

export function heightInNormal(window: Size): number {
  return Math.max(120, window.height - ROOM_ABOVE - ROOM_BELOW);
}

export function heightInOverview(window: Size, zoom: number, contentHeight: number): number {
  const room = Math.max(120, window.height - OVERVIEW_ROOM_ABOVE - OVERVIEW_ROOM_BELOW);
  const whole = Math.max(heightInNormal(window) * zoom, contentHeight * zoom + HEADER_HEIGHT);
  return Math.min(room, whole);
}
