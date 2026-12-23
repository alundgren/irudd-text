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
const NARROWEST_READING = 320;
const WIDEST_TEXT = 920;
const TEXT_BESIDE_PAGE = 600;
const BOTH_WIDTH = TEXT_BESIDE_PAGE + PAGE_WIDTH;
const SMALLEST_PAGE_SCALE = 0.6;
const NARROWEST_SIDE_BY_SIDE = 420;
const ROOM_AROUND_SHEET = 28;
const TEXT_EDGE_COLUMNS = 13;
const NARROWEST_CHOSEN = 320;
const WIDEST_CHOSEN = 6_000;
const LARGEST_READING_ZOOM = 2.6;
const SIDE_ROOM = 14;
const OVERVIEW_HEADING_HEIGHT = 800;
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
  readonly widest?: number | undefined;
  readonly textWidth?: number | undefined;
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

export function widthSideBySide(sheetCount: number, windowWidth: number): number {
  const available = windowWidth - ROOM_AROUND_SHEET - (sheetCount - 1) * SHEET_GAP;
  return Math.max(NARROWEST_SIDE_BY_SIDE, available / sheetCount);
}

export function pageScaleFor(
  content: Pick<SheetContent, "view" | "hasNotes">,
  windowWidth: number,
): number {
  const notesWidth = content.hasNotes ? NOTES_WIDTH : 0;
  const fitting = (windowWidth - ROOM_AROUND_SHEET - notesWidth) / BOTH_WIDTH;
  return content.view === "both" ? Math.max(SMALLEST_PAGE_SCALE, Math.min(1, fitting)) : 1;
}

export function chosenTextWidth(wanted: number): number {
  return Math.round(Math.max(NARROWEST_CHOSEN, Math.min(WIDEST_CHOSEN, wanted)));
}

export function widthOfText(longestLine: number, columnWidth: number): number {
  return Math.ceil((longestLine + TEXT_EDGE_COLUMNS) * columnWidth);
}

export function restingSize(content: SheetContent, windowWidth: number): SheetSize {
  const notesWidth = content.hasNotes ? NOTES_WIDTH : 0;
  const wanted = widthOfText(content.longestLine, content.columnWidth);
  const fitting = Math.max(NARROWEST_SIDE_BY_SIDE, windowWidth - ROOM_AROUND_SHEET - notesWidth);
  const text = Math.min(fitting, WIDEST_TEXT, Math.max(NARROWEST_TEXT, wanted));
  const pageScale = pageScaleFor(content, windowWidth);
  const { textWidth } = content;
  const widths: Readonly<Record<SheetView, number>> = {
    text: textWidth ?? Math.min(text, content.widest ?? Infinity),
    both: (textWidth ?? TEXT_BESIDE_PAGE * pageScale) + PAGE_WIDTH * pageScale,
    preview: PAGE_WIDTH,
  };
  return { width: widths[content.view], notesWidth };
}

export function readingZoomLimits(
  content: SheetContent,
  window: Size,
): { readonly start: number; readonly largest: number } {
  if (content.view !== "preview") {
    return { start: 1, largest: LARGEST_READING_ZOOM };
  }
  const { width, notesWidth } = restingSize(content, window.width);
  const filling = (window.width - 2 * READING_EDGE) / (width + notesWidth);
  return {
    start: Math.max(1, Math.min(LARGEST_READING_ZOOM, filling)),
    largest: LARGEST_READING_ZOOM,
  };
}

export function readingSize(content: SheetContent, window: Size, zoom: number): SheetSize {
  const resting = restingSize({ ...content, textWidth: undefined }, window.width);
  if (content.view === "preview") {
    return resting;
  }
  const available = (window.width - 2 * READING_EDGE) / zoom - resting.notesWidth;
  const smallest = content.view === "both" ? resting.width / zoom : NARROWEST_READING;
  return { width: Math.max(smallest, available), notesWidth: resting.notesWidth };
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

export function cameraForNotes(sheet: PlacedSheet, windowWidth: number, zoom: number): number {
  const whole = sheet.width + sheet.notesWidth;
  const visible = windowWidth / zoom;
  return whole <= visible - ROOM_AROUND_SHEET
    ? sheet.left + whole / 2
    : sheet.left + whole + (SIDE_ROOM / zoom - visible / 2);
}

export function cameraShowing(
  layout: StripLayout,
  sheet: PlacedSheet,
  windowWidth: number,
  zoom: number,
): number {
  return showsWholeStrip(layout, windowWidth, zoom)
    ? layout.width / 2
    : cameraFor(sheet, windowWidth, zoom);
}

function showsWholeStrip(layout: StripLayout, windowWidth: number, zoom: number): boolean {
  return layout.width * zoom <= windowWidth - ROOM_AROUND_SHEET;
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
  if (showsWholeStrip(layout, windowWidth, zoom)) {
    return { smallest: layout.width / 2, largest: layout.width / 2 };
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
