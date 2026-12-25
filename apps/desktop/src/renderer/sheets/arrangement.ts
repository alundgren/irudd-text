import type { SheetView } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { possibleView } from "../shared/file-names.ts";

export const EVEN_SHARE = 0.5;
export const MOST_SHOWN = 2;

export interface Sheet {
  readonly uri: DocumentUri;
  readonly view: SheetView;
  readonly stashed: boolean;
}

export interface Arrangement {
  readonly sheets: readonly Sheet[];
  readonly shown: readonly DocumentUri[];
  readonly share: number;
  readonly loneAt: PartOfWindow;
  readonly activeUri: DocumentUri | undefined;
}

type Shown = Pick<Arrangement, "shown" | "share" | "loneAt">;

export interface Change {
  readonly arrangement: Arrangement;
  readonly closed: readonly DocumentUri[];
}

export type Side = "left" | "right";

export type PartOfWindow = Side | "full";

export type MustKeep = (uri: DocumentUri) => boolean;

export const NOTHING_OPEN: Arrangement = {
  sheets: [],
  shown: [],
  share: EVEN_SHARE,
  loneAt: "full",
  activeUri: undefined,
};

export function sheetAt(
  { sheets }: Pick<Arrangement, "sheets">,
  uri: DocumentUri | undefined,
): Sheet | undefined {
  return sheets.find((sheet) => sheet.uri === uri);
}

function placesInStash({ sheets }: Pick<Arrangement, "sheets">): readonly DocumentUri[] {
  return sheets.filter((sheet) => sheet.stashed).map(({ uri }) => uri);
}

export function stashOf(
  arrangement: Pick<Arrangement, "sheets" | "shown">,
): readonly DocumentUri[] {
  return placesInStash(arrangement).filter((uri) => !arrangement.shown.includes(uri));
}

export function mateOf({ shown }: Arrangement, uri: DocumentUri): DocumentUri | undefined {
  return shown.includes(uri) ? shown.find((other) => other !== uri) : undefined;
}

export function partOf(
  { shown, loneAt }: Pick<Arrangement, "shown" | "loneAt">,
  uri: DocumentUri,
): PartOfWindow | undefined {
  if (!shown.includes(uri)) {
    return undefined;
  }
  return shown.length < MOST_SHOWN ? loneAt : shown[0] === uri ? "left" : "right";
}

export function isFull({ shown, loneAt }: Arrangement): boolean {
  return shown.length === MOST_SHOWN || (shown.length > 0 && loneAt === "full");
}

export function fillWithLone(arrangement: Arrangement): Arrangement {
  return arrangement.loneAt === "full" ? arrangement : { ...arrangement, loneAt: "full" };
}

export function activate(arrangement: Arrangement, uri: DocumentUri): Arrangement {
  return arrangement.activeUri === uri || !arrangement.shown.includes(uri)
    ? arrangement
    : { ...arrangement, activeUri: uri };
}

function atTheEnd(sheets: readonly Sheet[], uri: DocumentUri): readonly Sheet[] {
  const isMoved = (sheet: Sheet): boolean => sheet.uri === uri;
  return [
    ...sheets.filter((sheet) => !isMoved(sheet)),
    ...sheets.filter(isMoved).map((sheet) => ({ ...sheet, stashed: true })),
  ];
}

function withoutReplaced(arrangement: Arrangement, mustKeep: MustKeep): Change {
  const replaced = arrangement.sheets
    .filter(({ uri, stashed }) => !stashed && !arrangement.shown.includes(uri))
    .map(({ uri }) => uri);
  if (replaced.length === 0) {
    return { arrangement, closed: [] };
  }
  const closed = replaced.filter((uri) => !mustKeep(uri));
  const sheets = replaced
    .filter(mustKeep)
    .reduce(atTheEnd, arrangement.sheets)
    .filter(({ uri }) => !closed.includes(uri));
  return { arrangement: { ...arrangement, sheets }, closed };
}

export function shownWith(
  { shown, share, loneAt }: Arrangement,
  uri: DocumentUri,
  at: PartOfWindow,
): Shown {
  const isPair = shown.length === MOST_SHOWN;
  const takesPlaceOfLone = !isPair && loneAt === at;
  const others = shown.filter((other) => other !== uri);
  const mate = at === "left" ? others.at(-1) : others[0];
  if (at === "full" || mate === undefined || takesPlaceOfLone) {
    return { shown: [uri], share: EVEN_SHARE, loneAt: at };
  }
  const next = at === "left" ? [uri, mate] : [mate, uri];
  const hasSwapped = isPair && others.length === 1 && next[0] !== shown[0];
  return {
    shown: next,
    share: hasSwapped ? 1 - share : isPair ? share : EVEN_SHARE,
    loneAt: "full",
  };
}

function bringIn(
  arrangement: Arrangement,
  sheet: Sheet,
  window: Shown,
  mustKeep: MustKeep,
): Change {
  const { sheets } = arrangement;
  return withoutReplaced(
    {
      sheets: sheetAt(arrangement, sheet.uri) ? sheets : [...sheets, sheet],
      ...window,
      activeUri: sheet.uri,
    },
    mustKeep,
  );
}

export function showIn(
  arrangement: Arrangement,
  sheet: Sheet,
  at: PartOfWindow,
  mustKeep: MustKeep,
): Change {
  return bringIn(arrangement, sheet, shownWith(arrangement, sheet.uri, at), mustKeep);
}

export function showInstead(arrangement: Arrangement, sheet: Sheet, mustKeep: MustKeep): Change {
  const { shown, share, activeUri } = arrangement;
  if (shown.includes(sheet.uri)) {
    return { arrangement: activate(arrangement, sheet.uri), closed: [] };
  }
  const index = shown.findIndex((uri) => uri === activeUri);
  const next = shown.length < MOST_SHOWN ? [sheet.uri] : shown.with(Math.max(0, index), sheet.uri);
  return bringIn(arrangement, sheet, { shown: next, share, loneAt: "full" }, mustKeep);
}

function changeSheet(
  arrangement: Arrangement,
  uri: DocumentUri,
  change: Partial<Sheet>,
): Arrangement {
  const sheets = arrangement.sheets.map((sheet) =>
    sheet.uri === uri ? { ...sheet, ...change } : sheet,
  );
  return { ...arrangement, sheets };
}

export function setView(arrangement: Arrangement, uri: DocumentUri, view: SheetView): Arrangement {
  return sheetAt(arrangement, uri)?.view === view
    ? arrangement
    : changeSheet(arrangement, uri, { view });
}

export function setShare(arrangement: Arrangement, share: number): Arrangement {
  return arrangement.shown.length < MOST_SHOWN || arrangement.share === share
    ? arrangement
    : { ...arrangement, share };
}

function loneAtOnceAlone(before: Arrangement, [left]: readonly DocumentUri[]): PartOfWindow {
  return (left !== undefined && partOf(before, left)) || "full";
}

function withoutShown(arrangement: Arrangement, uri: DocumentUri): Arrangement {
  const { shown, activeUri } = arrangement;
  if (!shown.includes(uri)) {
    return arrangement;
  }
  const left = shown.filter((other) => other !== uri);
  return {
    ...arrangement,
    shown: left,
    loneAt: loneAtOnceAlone(arrangement, left),
    activeUri: activeUri === uri ? left[0] : activeUri,
  };
}

export function putAway(arrangement: Arrangement, uri: DocumentUri): Arrangement {
  const hasPlace = placesInStash(arrangement).includes(uri);
  const sheets = hasPlace ? arrangement.sheets : atTheEnd(arrangement.sheets, uri);
  return withoutShown({ ...arrangement, sheets }, uri);
}

export function moveInStash(
  arrangement: Arrangement,
  sheet: Sheet,
  before: DocumentUri | undefined,
): Arrangement {
  const { sheets } = arrangement;
  const others = sheets.filter(({ uri }) => uri !== sheet.uri);
  const index = others.findIndex(({ uri }) => uri === before);
  const place = index === -1 ? others.length : index;
  const known = sheets.indexOf(sheet);
  return sheet.stashed && known === place
    ? arrangement
    : { ...arrangement, sheets: others.toSpliced(place, 0, { ...sheet, stashed: true }) };
}

export function putInStash(
  arrangement: Arrangement,
  sheet: Sheet,
  before: DocumentUri | undefined,
): Arrangement {
  return withoutShown(moveInStash(arrangement, sheet, before), sheet.uri);
}

export function closeSheet(arrangement: Arrangement, uri: DocumentUri): Arrangement {
  if (!sheetAt(arrangement, uri)) {
    return arrangement;
  }
  const sheets = arrangement.sheets.filter((sheet) => sheet.uri !== uri);
  return { ...withoutShown(arrangement, uri), sheets };
}

export function neighbourOf(
  arrangement: Arrangement,
  uri: DocumentUri | undefined,
  step: 1 | -1,
): DocumentUri | undefined {
  const places = placesInStash(arrangement);
  const inOrder = step === 1 ? places : places.toReversed();
  const index = inOrder.findIndex((other) => other === uri);
  return inOrder.slice(index + 1).find((other) => !arrangement.shown.includes(other));
}

export function goBackTo(
  earlier: Arrangement,
  now: Arrangement,
  reopened: readonly DocumentUri[],
  mustKeep: MustKeep,
): Change {
  const isHere = (uri: DocumentUri): boolean =>
    reopened.includes(uri) || sheetAt(now, uri) !== undefined;
  const back = earlier.sheets
    .filter(({ uri }) => isHere(uri))
    .map((sheet) => ({ ...sheet, view: sheetAt(now, sheet.uri)?.view ?? sheet.view }));
  const later = now.sheets
    .filter(({ uri }) => !sheetAt(earlier, uri))
    .map((sheet) => ({ ...sheet, stashed: false }));
  const shown = earlier.shown.filter(isHere);
  const { share, activeUri } = earlier;
  return withoutReplaced(
    {
      sheets: [...back, ...later],
      shown,
      share,
      loneAt: loneAtOnceAlone(earlier, shown),
      activeUri: activeUri !== undefined && shown.includes(activeUri) ? activeUri : shown[0],
    },
    mustKeep,
  );
}

export function keptTogether(own: Arrangement, scene: Arrangement, mustKeep: MustKeep): Change {
  const added = scene.sheets.filter(({ uri }) => !sheetAt(own, uri));
  return withoutReplaced({ ...scene, sheets: [...own.sheets, ...added] }, mustKeep);
}

export function restoredFrom(
  saved: Pick<Arrangement, "sheets" | "shown" | "share"> & {
    readonly activeUri?: DocumentUri | undefined;
  },
  canOpen: MustKeep,
  forgotten: readonly DocumentUri[],
): Arrangement {
  const sheets = [
    ...saved.sheets
      .filter(({ uri }) => canOpen(uri))
      .map((sheet): Sheet => ({ ...sheet, view: possibleView(sheet.uri, sheet.view) })),
    ...forgotten
      .filter((uri) => !sheetAt(saved, uri))
      .map((uri): Sheet => ({ uri, view: possibleView(uri, "text"), stashed: true })),
  ];
  const isOpen = (uri: DocumentUri): boolean => sheetAt({ sheets }, uri) !== undefined;
  const shown = saved.shown.filter(isOpen).slice(0, MOST_SHOWN);
  const { activeUri } = saved;
  return withoutReplaced(
    {
      sheets,
      shown,
      share: saved.share,
      loneAt: "full",
      activeUri: activeUri !== undefined && shown.includes(activeUri) ? activeUri : shown[0],
    },
    () => true,
  ).arrangement;
}
