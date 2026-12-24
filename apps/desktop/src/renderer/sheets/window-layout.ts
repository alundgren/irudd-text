import type { DocumentUri } from "@irudd-text/core";
import type { Arrangement } from "./arrangement.ts";

export const PAIR_GAP = 14;
export const ROOM_ABOVE = 10;
export const SIDE_ROOM = ROOM_ABOVE;
export const PAGE_WIDTH = 780;
export const HEADER_HEIGHT = 44;

const ROOM_BELOW = 10;
const NARROWEST_SHEET = 260;
const NARROWEST_BESIDE_NOTES = 340;
const WIDEST_NOTES = 340;
const NARROWEST_NOTES = 220;
const SHORTEST_SHEET = 120;

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Box extends Size {
  readonly left: number;
  readonly top: number;
}

export interface SheetSize {
  readonly whole: number;
  readonly paper: number;
  readonly notes: number;
}

export interface Slot {
  readonly left: number;
  readonly size: SheetSize;
}

export function fullWidth(windowWidth: number): number {
  return Math.max(NARROWEST_SHEET, windowWidth - 2 * SIDE_ROOM);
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

export function slotsIn(
  windowWidth: number,
  { shown: [left, right], share }: Pick<Arrangement, "shown" | "share">,
  hasNotes: (uri: DocumentUri) => boolean,
): ReadonlyMap<DocumentUri, Slot> {
  const slots = new Map<DocumentUri, Slot>();
  const whole = fullWidth(windowWidth);
  if (left === undefined) {
    return slots;
  }
  if (right === undefined) {
    return slots.set(left, { left: SIDE_ROOM, size: withNotes(whole, hasNotes(left)) });
  }
  const room = whole - PAIR_GAP;
  const first = Math.round(room * shareWithin(share, windowWidth));
  return slots.set(left, { left: SIDE_ROOM, size: withNotes(first, hasNotes(left)) }).set(right, {
    left: SIDE_ROOM + first + PAIR_GAP,
    size: withNotes(room - first, hasNotes(right)),
  });
}

export function heightOfSheet(window: Size): number {
  return Math.max(SHORTEST_SHEET, window.height - ROOM_ABOVE - ROOM_BELOW);
}
