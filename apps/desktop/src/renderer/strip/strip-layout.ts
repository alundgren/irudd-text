import type { SheetView } from "@irudd-text/authority";

export const SHEET_GAP = 30;
export const NOTES_WIDTH = 340;
export const PAGE_WIDTH = 780;
export const READING_EDGE = 56;
export const ROOM_ABOVE = 10;
export const ROOM_BELOW = 30;
export const TEXT_DISTANCE_ZOOM = 0.62;
export const OUTLINE_DISTANCE_ZOOM = 0.33;
export const SMALLEST_ZOOM = 0.12;

const NARROWEST_TEXT = 640;
const WIDEST_TEXT = 920;
const TEXT_BESIDE_PAGE = 600;
const TEXT_EDGE_COLUMNS = 9;
const LARGEST_READING_ZOOM = 2.6;
const SIDE_ROOM = 14;
const OVERVIEW_HEADING_HEIGHT = 700;
export const OVERVIEW_LINE_HEIGHT = 4;

export type Distance = "text" | "outline" | "overview";

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface SheetContent {
  readonly view: SheetView;
  readonly longestLine: number;
  readonly columnWidth: number;
  readonly hasNotes: boolean;
  readonly lineCount: number;
}

export interface SheetSize {
  readonly width: number;
  readonly notesWidth: number;
}

export interface PlacedSheet extends SheetSize {
  readonly left: number;
}

export interface StripLayout {
  readonly sheets: readonly PlacedSheet[];
  readonly width: number;
}

export function distanceAt(zoom: number): Distance {
  if (zoom > TEXT_DISTANCE_ZOOM) {
    return "text";
  }
  return zoom > OUTLINE_DISTANCE_ZOOM ? "outline" : "overview";
}

export function restingSize(content: SheetContent): SheetSize {
  const wanted = Math.ceil((content.longestLine + TEXT_EDGE_COLUMNS) * content.columnWidth);
  const widths: Readonly<Record<SheetView, number>> = {
    text: Math.max(NARROWEST_TEXT, Math.min(WIDEST_TEXT, wanted)),
    both: TEXT_BESIDE_PAGE + PAGE_WIDTH,
    preview: PAGE_WIDTH,
  };
  return { width: widths[content.view], notesWidth: content.hasNotes ? NOTES_WIDTH : 0 };
}

export function readingZoomLimits(
  view: SheetView,
  window: Size,
): { readonly start: number; readonly largest: number } {
  if (view !== "preview") {
    return { start: 1, largest: LARGEST_READING_ZOOM };
  }
  const filling = (window.width - 2 * READING_EDGE) / PAGE_WIDTH;
  const start = Math.max(1, Math.min(LARGEST_READING_ZOOM, filling));
  return { start, largest: Math.max(start, LARGEST_READING_ZOOM) };
}

export function readingSize(content: SheetContent, window: Size, zoom: number): SheetSize {
  const resting = restingSize(content);
  if (content.view === "preview") {
    return resting;
  }
  const available = (window.width - 2 * READING_EDGE) / zoom;
  const smallest = content.view === "both" ? resting.width / zoom : 0;
  return { width: Math.max(320, smallest, available), notesWidth: 0 };
}

export function layOut(sizes: readonly SheetSize[]): StripLayout {
  let left = 0;
  const sheets = sizes.map((size) => {
    const placed = { ...size, left };
    left += size.width + size.notesWidth + SHEET_GAP;
    return placed;
  });
  return { sheets, width: Math.max(0, left - SHEET_GAP) };
}

export function sheetHeight(window: Size, zoom: number, lineCount: number): number {
  const filling = Math.max(120, window.height - ROOM_ABOVE - ROOM_BELOW) / zoom;
  return distanceAt(zoom) === "overview"
    ? Math.min(filling, OVERVIEW_HEADING_HEIGHT + lineCount * OVERVIEW_LINE_HEIGHT)
    : filling;
}

export function cameraFor(sheet: PlacedSheet, windowWidth: number, zoom: number): number {
  const whole = sheet.width + sheet.notesWidth;
  const visible = windowWidth / zoom;
  if (whole <= visible - 24) {
    return sheet.left + whole / 2;
  }
  return sheet.left + visible / 2 - SIDE_ROOM / zoom;
}

export function cameraLimits(
  layout: StripLayout,
  windowWidth: number,
  zoom: number,
): { readonly smallest: number; readonly largest: number } {
  const first = layout.sheets[0];
  const last = layout.sheets.at(-1);
  if (!first || !last) {
    return { smallest: 0, largest: 0 };
  }
  const smallest = cameraFor(first, windowWidth, zoom);
  const showingRightEdge = layout.width - (windowWidth / 2 - SIDE_ROOM) / zoom;
  return {
    smallest,
    largest: Math.max(smallest, cameraFor(last, windowWidth, zoom), showingRightEdge),
  };
}

export function overviewZoom(layout: StripLayout, windowWidth: number): number {
  const everything = (windowWidth - 80) / Math.max(1, layout.width);
  return Math.max(SMALLEST_ZOOM, Math.min(OUTLINE_DISTANCE_ZOOM, everything));
}

export function indexAtDrop(
  layout: StripLayout,
  draggedIndex: number,
  draggedCentre: number,
): number {
  const others = layout.sheets.filter((_, index) => index !== draggedIndex);
  return others.filter((sheet) => sheet.left + sheet.width / 2 < draggedCentre).length;
}
