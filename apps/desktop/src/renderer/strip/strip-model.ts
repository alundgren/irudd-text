import type { SheetView, SheetWidth } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";

export interface Sheet {
  readonly uri: DocumentUri;
  readonly view: SheetView;
  readonly loose: boolean;
  readonly width?: SheetWidth | undefined;
}

export interface StripState {
  readonly sheets: readonly Sheet[];
  readonly activeUri: DocumentUri | undefined;
}

export const EMPTY_STRIP: StripState = { sheets: [], activeUri: undefined };

function indexOfSheet(strip: StripState, uri: DocumentUri | undefined): number {
  return strip.sheets.findIndex((sheet) => sheet.uri === uri);
}

export function sheetAt(strip: StripState, uri: DocumentUri | undefined): Sheet | undefined {
  return strip.sheets[indexOfSheet(strip, uri)];
}

export function activate(strip: StripState, uri: DocumentUri): StripState {
  return strip.activeUri === uri || !sheetAt(strip, uri) ? strip : { ...strip, activeUri: uri };
}

export function showLoose(
  strip: StripState,
  uri: DocumentUri,
  view: SheetView,
): { readonly strip: StripState; readonly replacedUri: DocumentUri | undefined } {
  if (sheetAt(strip, uri)) {
    return { strip: activate(strip, uri), replacedUri: undefined };
  }
  const replaced = strip.sheets.find((sheet) => sheet.loose);
  const activeIndex = indexOfSheet(strip, strip.activeUri);
  const placeOfReplaced = indexOfSheet(strip, replaced?.uri);
  const isReplacingActive = replaced !== undefined && replaced.uri === strip.activeUri;
  const others = strip.sheets.filter((sheet) => sheet !== replaced);
  const activeAmongOthers = others.findIndex((sheet) => sheet.uri === strip.activeUri);
  const nextToActive = activeIndex === -1 ? others.length : activeAmongOthers + 1;
  const place = isReplacingActive ? placeOfReplaced : nextToActive;
  return {
    strip: { sheets: others.toSpliced(place, 0, { uri, view, loose: true }), activeUri: uri },
    replacedUri: replaced?.uri,
  };
}

export function addSheet(strip: StripState, uri: DocumentUri, view: SheetView): StripState {
  if (sheetAt(strip, uri)) {
    return activate(strip, uri);
  }
  const activeIndex = indexOfSheet(strip, strip.activeUri);
  const place = activeIndex === -1 ? strip.sheets.length : activeIndex + 1;
  return { sheets: strip.sheets.toSpliced(place, 0, { uri, view, loose: false }), activeUri: uri };
}

function changeSheet(
  strip: StripState,
  uri: DocumentUri,
  change: (sheet: Sheet) => Sheet,
): StripState {
  const index = indexOfSheet(strip, uri);
  const sheet = strip.sheets[index];
  if (!sheet) {
    return strip;
  }
  const changed = change(sheet);
  return changed === sheet ? strip : { ...strip, sheets: strip.sheets.with(index, changed) };
}

export function keep(strip: StripState, uri: DocumentUri): StripState {
  return changeSheet(strip, uri, (sheet) => (sheet.loose ? { ...sheet, loose: false } : sheet));
}

export function setView(strip: StripState, uri: DocumentUri, view: SheetView): StripState {
  return changeSheet(strip, uri, (sheet) => (sheet.view === view ? sheet : { ...sheet, view }));
}

export function setWidth(
  strip: StripState,
  uri: DocumentUri,
  width: SheetWidth | undefined,
): StripState {
  return changeSheet(strip, uri, (sheet) =>
    sheet.width === width ? sheet : { ...sheet, width, loose: false },
  );
}

export function moveSheet(strip: StripState, uri: DocumentUri, toIndex: number): StripState {
  const from = indexOfSheet(strip, uri);
  const sheet = strip.sheets[from];
  const to = Math.max(0, Math.min(strip.sheets.length - 1, toIndex));
  if (!sheet || from === to) {
    return strip;
  }
  const moved = { ...sheet, loose: false };
  return { ...strip, sheets: strip.sheets.toSpliced(from, 1).toSpliced(to, 0, moved) };
}

export function closeSheet(strip: StripState, uri: DocumentUri): StripState {
  const index = indexOfSheet(strip, uri);
  if (index === -1) {
    return strip;
  }
  const sheets = strip.sheets.toSpliced(index, 1);
  const neighbour = sheets[Math.min(index, sheets.length - 1)];
  return {
    sheets,
    activeUri: strip.activeUri === uri ? neighbour?.uri : strip.activeUri,
  };
}

export function replaceSheet(
  strip: StripState,
  oldUri: DocumentUri,
  newUri: DocumentUri,
): StripState {
  if (sheetAt(strip, newUri)) {
    return activate(closeSheet(strip, oldUri), newUri);
  }
  const replaced = changeSheet(strip, oldUri, (sheet) => ({ ...sheet, uri: newUri, loose: false }));
  return strip.activeUri === oldUri ? { ...replaced, activeUri: newUri } : replaced;
}

export function neighbourOf(
  strip: StripState,
  uri: DocumentUri | undefined,
  step: 1 | -1,
): DocumentUri | undefined {
  return strip.sheets[indexOfSheet(strip, uri) + step]?.uri;
}
