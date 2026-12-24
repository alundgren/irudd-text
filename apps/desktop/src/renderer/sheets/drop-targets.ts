import type { DocumentUri } from "@irudd-text/core";
import type { PartOfWindow } from "./arrangement.ts";

const SIDE_PART = 1 / 3;
const HALF = 1 / 2;
const STASH_EDGE_HEIGHT = 64;
const PULLED_UP = 22;
const CLEAR_OF_EDGE = 20;

export type DropTarget =
  | { readonly kind: "home" }
  | { readonly kind: "off" }
  | { readonly kind: "away" }
  | { readonly kind: "window"; readonly at: PartOfWindow }
  | { readonly kind: "stash"; readonly before: DocumentUri | undefined };

const HOME: DropTarget = { kind: "home" };
const AWAY: DropTarget = { kind: "away" };

export function isSameTarget(one: DropTarget | undefined, other: DropTarget | undefined): boolean {
  if (one?.kind === "window" && other?.kind === "window") {
    return one.at === other.at;
  }
  if (one?.kind === "stash" && other?.kind === "stash") {
    return one.before === other.before;
  }
  return one?.kind === other?.kind;
}

export function targetInWindow(
  part: number,
  shown: readonly DocumentUri[],
  heldUri: DocumentUri,
): DropTarget {
  const others = shown.filter((uri) => uri !== heldUri);
  if (others.length === 0 && shown.length > 0) {
    return HOME;
  }
  const at = part < SIDE_PART ? "left" : part > 1 - SIDE_PART ? "right" : "full";
  const own = shown.length === others.length ? undefined : shown[0] === heldUri ? "left" : "right";
  return at === own ? HOME : { kind: "window", at };
}

export function targetInPair(
  part: number,
  shown: readonly DocumentUri[],
  heldUri: DocumentUri,
): DropTarget {
  const at = part < HALF ? "left" : "right";
  const own = shown[0] === heldUri ? "left" : "right";
  return at === own ? HOME : { kind: "window", at };
}

export interface OrderInStash {
  readonly places: readonly DocumentUri[];
  readonly heldUri: DocumentUri;
  readonly isHeldShown: boolean;
}

export function targetInStash(
  index: number,
  { places, heldUri, isHeldShown }: OrderInStash,
): DropTarget {
  const others = places.filter((uri) => uri !== heldUri);
  const isOwnPlace = places[index] === heldUri;
  if (isOwnPlace) {
    return isHeldShown ? AWAY : HOME;
  }
  return { kind: "stash", before: others[index] };
}

export class StashEdge {
  private readonly startY: number;
  private hasBeenClear = false;

  constructor(startY: number) {
    this.startY = startY;
  }

  isReachedAt(y: number): boolean {
    this.hasBeenClear ||= y > STASH_EDGE_HEIGHT + CLEAR_OF_EDGE;
    return y < STASH_EDGE_HEIGHT && (this.hasBeenClear || this.startY - y > PULLED_UP);
  }
}
