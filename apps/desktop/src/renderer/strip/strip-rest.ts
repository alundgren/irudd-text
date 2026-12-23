import { SHEET_GAP, SIDE_ROOM } from "./strip-layout.ts";

const SPARE_IN_GROUP = 60;
const SLIVER = 8;
const REACH_AHEAD = 80;
const REACH_BEHIND = 36;
const FULL_REACH_WIDTH = 400;

export interface PlacedSheet {
  readonly left: number;
  readonly width: number;
}

export interface PlacedStrip {
  readonly sheets: readonly PlacedSheet[];
  readonly left: number;
  readonly right: number;
}

interface RestingPlace {
  readonly shift: number;
  readonly first: number;
  readonly last: number;
  readonly misfit: number;
}

export interface StripRests {
  readonly smallest: number;
  readonly largest: number;
  readonly places: readonly RestingPlace[];
  readonly groups: readonly RestingPlace[];
}

export interface Approach {
  readonly from?: number;
  readonly direction?: number;
  readonly reach?: number;
}

export function placeStrip(
  widths: readonly number[],
  held: { readonly index: number; readonly left: number },
): PlacedStrip {
  const before = widths.slice(0, held.index).reduce((sum, width) => sum + width + SHEET_GAP, 0);
  let left = held.left - before;
  const start = left;
  const sheets = widths.map((width) => {
    const placed = { left, width };
    left += width + SHEET_GAP;
    return placed;
  });
  return { sheets, left: start, right: Math.max(start, left - SHEET_GAP) };
}

function rightOf(sheet: PlacedSheet): number {
  return sheet.left + sheet.width;
}

function groupsFillingWindow(strip: PlacedStrip, windowWidth: number): readonly RestingPlace[] {
  const full = windowWidth - 2 * SIDE_ROOM;
  return strip.sheets
    .flatMap((start, first) =>
      strip.sheets.slice(first).map((end, more) => {
        const total = rightOf(end) - start.left;
        const shift = (windowWidth - total) / 2 - start.left;
        return { shift, first, last: first + more, total, misfit: Math.abs(total - full) };
      }),
    )
    .filter(({ total }) => total >= full - SPARE_IN_GROUP && total <= windowWidth - 2 * SLIVER)
    .toSorted((one, other) => one.misfit - other.misfit);
}

export function whereStripRests(strip: PlacedStrip, windowWidth: number): StripRests {
  const total = strip.right - strip.left;
  if (total <= windowWidth - 2 * SLIVER) {
    const shift = (windowWidth - total) / 2 - strip.left;
    const whole = { shift, first: 0, last: strip.sheets.length - 1, misfit: 0 };
    return { smallest: shift, largest: shift, places: [whole], groups: [whole] };
  }
  const groups = groupsFillingWindow(strip, windowWidth);
  const edges = strip.sheets.map((sheet, index) => {
    const alone = { first: index, last: index, misfit: Infinity };
    return {
      start: groups.find(({ first }) => first === index) ?? {
        ...alone,
        shift: SIDE_ROOM - sheet.left,
      },
      end: groups.find(({ last }) => last === index) ?? {
        ...alone,
        shift: windowWidth - SIDE_ROOM - rightOf(sheet),
      },
    };
  });
  const largest = edges[0]?.start.shift ?? 0;
  const smallest = Math.min(largest, edges.at(-1)?.end.shift ?? 0);
  const places = edges
    .flatMap(({ start, end }) => [start, end])
    .map((place) => ({ ...place, shift: within({ smallest, largest }, place.shift) }));
  return { smallest, largest, places, groups };
}

export function within(
  { smallest, largest }: Pick<StripRests, "smallest" | "largest">,
  shift: number,
): number {
  return Math.max(smallest, Math.min(largest, shift));
}

function nearest(shifts: readonly number[], from: number): number | undefined {
  return shifts.toSorted((one, other) => Math.abs(one - from) - Math.abs(other - from))[0];
}

export function restNear(
  strip: PlacedStrip,
  windowWidth: number,
  { from = 0, direction = 0, reach = REACH_AHEAD }: Approach,
): number | undefined {
  const reachable = whereStripRests(strip, windowWidth).places.filter(({ shift, first, last }) => {
    const step = shift - from;
    const pull = Math.sign(step) === direction ? REACH_AHEAD : REACH_BEHIND;
    const width = Math.max(strip.sheets[first]?.width ?? 0, strip.sheets[last]?.width ?? 0);
    return Math.abs(step) <= Math.min(reach, pull) * Math.min(1, width / FULL_REACH_WIDTH);
  });
  return nearest(
    reachable.map(({ shift }) => shift),
    from,
  );
}

export function restAround(strip: PlacedStrip, windowWidth: number, index: number): number {
  const rests = whereStripRests(strip, windowWidth);
  const around = rests.groups.filter(({ first, last }) => first <= index && last >= index);
  const best = around[0]?.misfit ?? 0;
  const together = nearest(
    around.filter(({ misfit }) => misfit < best + 1).map(({ shift }) => shift),
    0,
  );
  if (together !== undefined) {
    return within(rests, together);
  }
  const sheet = strip.sheets[index];
  if (!sheet) {
    return within(rests, 0);
  }
  const toLeft = SIDE_ROOM - sheet.left;
  const toRight = windowWidth - SIDE_ROOM - rightOf(sheet);
  const overflows = sheet.width >= windowWidth - 2 * SIDE_ROOM;
  return within(rests, overflows || Math.abs(toLeft) <= Math.abs(toRight) ? toLeft : toRight);
}

export function shiftToShow(strip: PlacedStrip, windowWidth: number, index: number): number {
  const rests = whereStripRests(strip, windowWidth);
  const sheet = strip.sheets[index];
  if (!sheet) {
    return within(rests, 0);
  }
  const furthest = windowWidth - SIDE_ROOM - sheet.width;
  const shift = Math.max(SIDE_ROOM, Math.min(furthest, sheet.left)) - sheet.left;
  const settled = shift === 0 ? 0 : restNear(strip, windowWidth, { from: shift, reach: SIDE_ROOM });
  return within(rests, settled ?? shift);
}

export function indexAtDrop(
  strip: PlacedStrip,
  draggedIndex: number,
  draggedCentre: number,
): number {
  const others = strip.sheets.filter((_, index) => index !== draggedIndex);
  return others.filter((sheet) => sheet.left + sheet.width / 2 < draggedCentre).length;
}
