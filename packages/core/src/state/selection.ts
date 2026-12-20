import type { ChangeSet } from "../text/types.ts";
import type { NormalizedSelection, SelectionRange } from "./types.ts";

export function createSelection(anchor: number, head: number = anchor): SelectionRange {
  return { anchor, head };
}

export function normalizeSelection(selection: SelectionRange): NormalizedSelection {
  return {
    from: Math.min(selection.anchor, selection.head),
    to: Math.max(selection.anchor, selection.head),
    anchor: selection.anchor,
    head: selection.head,
  };
}

export function clampSelection(selection: SelectionRange, maxLength: number): SelectionRange {
  const clamp = (value: number): number => Math.max(0, Math.min(maxLength, Math.trunc(value)));
  return {
    anchor: clamp(selection.anchor),
    head: clamp(selection.head),
  };
}

export function mapSelection(selection: SelectionRange, changeSet: ChangeSet): SelectionRange {
  const anchorAssociation = selection.anchor <= selection.head ? 1 : -1;
  const headAssociation = selection.head >= selection.anchor ? 1 : -1;
  return {
    anchor: changeSet.mapPos(selection.anchor, anchorAssociation),
    head: changeSet.mapPos(selection.head, headAssociation),
  };
}
