import type { SheetView, SheetWidth } from "@irudd-text/authority";
import { uriAfterMove, type DocumentUri, type FileMove } from "@irudd-text/core";

const EVEN_SHARE = 0.5;

export interface Sheet {
  readonly uri: DocumentUri;
  readonly view: SheetView;
  readonly loose: boolean;
  readonly width?: SheetWidth | undefined;
  readonly shareWithNext?: number | undefined;
}

export interface StripState {
  readonly sheets: readonly Sheet[];
  readonly activeUri: DocumentUri | undefined;
}

export type Place = readonly [Sheet] | readonly [Sheet, Sheet];

export type Side = "left" | "right";

export type DropTarget =
  | { readonly kind: "home" }
  | { readonly kind: "off" }
  | { readonly kind: "between"; readonly index: number }
  | { readonly kind: "beside"; readonly uri: DocumentUri; readonly side: Side };

export const EMPTY_STRIP: StripState = { sheets: [], activeUri: undefined };

export function placesOf(sheets: readonly Sheet[]): readonly Place[] {
  const places: Place[] = [];
  let left: Sheet | undefined;
  for (const sheet of sheets) {
    if (left) {
      places.push([left, sheet]);
      left = undefined;
    } else if (sheet.shareWithNext === undefined) {
      places.push([sheet]);
    } else {
      left = sheet;
    }
  }
  return left ? [...places, [left]] : places;
}

function alone(sheet: Sheet): Sheet {
  return sheet.shareWithNext === undefined ? sheet : { ...sheet, shareWithNext: undefined };
}

function paired(left: Sheet, right: Sheet, share: number): readonly [Sheet, Sheet] {
  return [
    { ...left, loose: false, shareWithNext: share },
    { ...alone(right), loose: false },
  ];
}

function sheetsIn(places: readonly Place[]): readonly Sheet[] {
  return places.flatMap(([left, right]) => (right ? [left, alone(right)] : [alone(left)]));
}

export function pickSheets(
  sheets: readonly Sheet[],
  isPicked: (sheet: Sheet) => boolean,
): readonly Sheet[] {
  return sheetsIn(
    placesOf(sheets).flatMap((place): Place[] => {
      const [first, second] = place.filter(isPicked);
      return first ? [second ? [first, second] : [first]] : [];
    }),
  );
}

export function indexOfPlace(places: readonly Place[], uri: DocumentUri | undefined): number {
  return places.findIndex((place) => place.some((sheet) => sheet.uri === uri));
}

export function mateOf(strip: StripState, uri: DocumentUri): Sheet | undefined {
  const places = placesOf(strip.sheets);
  return places[indexOfPlace(places, uri)]?.find((sheet) => sheet.uri !== uri);
}

function indexOfSheet(strip: StripState, uri: DocumentUri | undefined): number {
  return strip.sheets.findIndex((sheet) => sheet.uri === uri);
}

export function sheetAt(strip: StripState, uri: DocumentUri | undefined): Sheet | undefined {
  return strip.sheets[indexOfSheet(strip, uri)];
}

export function activate(strip: StripState, uri: DocumentUri): StripState {
  return strip.activeUri === uri || !sheetAt(strip, uri) ? strip : { ...strip, activeUri: uri };
}

function insertNextToActive(
  places: readonly Place[],
  activeUri: DocumentUri | undefined,
  sheet: Sheet,
): readonly Sheet[] {
  const index = indexOfPlace(places, activeUri);
  return sheetsIn(places.toSpliced(index === -1 ? places.length : index + 1, 0, [sheet]));
}

export function showLoose(
  strip: StripState,
  uri: DocumentUri,
  view: SheetView,
): { readonly strip: StripState; readonly replacedUri: DocumentUri | undefined } {
  if (sheetAt(strip, uri)) {
    return { strip: activate(strip, uri), replacedUri: undefined };
  }
  const shown: Sheet = { uri, view, loose: true };
  const replaced = strip.sheets.find((sheet) => sheet.loose);
  const isReplacingActive = replaced !== undefined && replaced.uri === strip.activeUri;
  const others = placesOf(pickSheets(strip.sheets, (sheet) => sheet !== replaced));
  const sheets = isReplacingActive
    ? strip.sheets.with(indexOfSheet(strip, replaced.uri), shown)
    : insertNextToActive(others, strip.activeUri, shown);
  return { strip: { sheets, activeUri: uri }, replacedUri: replaced?.uri };
}

export function addSheet(strip: StripState, uri: DocumentUri, view: SheetView): StripState {
  return sheetAt(strip, uri)
    ? activate(strip, uri)
    : {
        sheets: insertNextToActive(placesOf(strip.sheets), strip.activeUri, {
          uri,
          view,
          loose: false,
        }),
        activeUri: uri,
      };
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

export function setShare(strip: StripState, leftUri: DocumentUri, share: number): StripState {
  return changeSheet(strip, leftUri, (sheet) =>
    sheet.shareWithNext === share || mateOf(strip, leftUri) === undefined
      ? sheet
      : { ...sheet, shareWithNext: share },
  );
}

function joined(old: Place, sheet: Sheet, side: Side): Place {
  const [left, right] = old;
  if (!right) {
    return side === "left" ? paired(sheet, left, EVEN_SHARE) : paired(left, sheet, EVEN_SHARE);
  }
  const isThereAlready = (side === "left" ? left : right).uri === sheet.uri;
  return isThereAlready ? old : paired(right, left, 1 - (left.shareWithNext ?? EVEN_SHARE));
}

export function arrange(strip: StripState, sheet: Sheet, target: DropTarget): StripState {
  const places = placesOf(strip.sheets);
  const without = (some: readonly Place[]): readonly Sheet[] =>
    pickSheets(sheetsIn(some), ({ uri }) => uri !== sheet.uri);
  if (target.kind === "between") {
    const before = without(places.slice(0, target.index));
    const after = without(places.slice(target.index));
    const sheets = [...before, { ...alone(sheet), loose: false }, ...after];
    const isUnmoved =
      mateOf(strip, sheet.uri) === undefined &&
      sheets.length === strip.sheets.length &&
      sheets.every(({ uri }, index) => uri === strip.sheets[index]?.uri);
    return isUnmoved ? strip : { ...strip, sheets };
  }
  if (target.kind !== "beside") {
    return strip;
  }
  const index = indexOfPlace(places, target.uri);
  const old = places[index];
  if (!old || (old.length === 2 && !old.some(({ uri }) => uri === sheet.uri))) {
    return strip;
  }
  const place = joined(old, sheet, target.side);
  return place === old
    ? strip
    : {
        ...strip,
        sheets: [
          ...without(places.slice(0, index)),
          ...sheetsIn([place]),
          ...without(places.slice(index + 1)),
        ],
      };
}

export function stepSheet(strip: StripState, uri: DocumentUri, step: 1 | -1): StripState {
  const places = placesOf(strip.sheets);
  const index = indexOfPlace(places, uri);
  const place = places[index];
  const sheet = place?.find((candidate) => candidate.uri === uri);
  if (!place || !sheet) {
    return strip;
  }
  const towards = step === 1 ? "right" : "left";
  const mate = place.find((candidate) => candidate !== sheet);
  if (mate && sheet === place[step === 1 ? 0 : 1]) {
    return arrange(strip, sheet, { kind: "beside", uri: mate.uri, side: towards });
  }
  const passed = mate ? 0 : 1;
  const next = step === 1 ? index + 1 + passed : index - passed;
  const isPastEnd = next < 0 || next > places.length;
  return isPastEnd ? strip : arrange(strip, sheet, { kind: "between", index: next });
}

export function closeSheet(strip: StripState, uri: DocumentUri): StripState {
  const index = indexOfSheet(strip, uri);
  if (index === -1) {
    return strip;
  }
  const sheets = pickSheets(strip.sheets, (sheet) => sheet.uri !== uri);
  const neighbour = mateOf(strip, uri) ?? sheets[Math.min(index, sheets.length - 1)];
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

export function stripAfterMove(strip: StripState, move: FileMove): StripState {
  return {
    sheets: strip.sheets.map((sheet) => ({ ...sheet, uri: uriAfterMove(sheet.uri, move) })),
    activeUri: strip.activeUri && uriAfterMove(strip.activeUri, move),
  };
}

export function neighbourOf(
  strip: StripState,
  uri: DocumentUri | undefined,
  step: 1 | -1,
): DocumentUri | undefined {
  return strip.sheets[indexOfSheet(strip, uri) + step]?.uri;
}

export function arrangedLike(strip: StripState, earlier: StripState): StripState {
  const now = new Map(strip.sheets.map((sheet) => [sheet.uri, sheet]));
  const back = pickSheets(earlier.sheets, ({ uri }) => now.has(uri)).map((sheet) => ({
    ...(now.get(sheet.uri) ?? sheet),
    width: sheet.width,
    shareWithNext: sheet.shareWithNext,
  }));
  const isNew = ({ uri }: Sheet): boolean => !back.some((sheet) => sheet.uri === uri);
  return { ...strip, sheets: [...back, ...pickSheets(strip.sheets, isNew)] };
}
