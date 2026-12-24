import type { DocumentUri } from "@irudd-text/core";
import { partOf, type Arrangement, type PartOfWindow } from "./arrangement.ts";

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

export function isSameTarget(one: DropTarget | undefined, other: DropTarget | undefined): boolean {
  if (one?.kind === "window" && other?.kind === "window") {
    return one.at === other.at;
  }
  if (one?.kind === "stash" && other?.kind === "stash") {
    return one.before === other.before;
  }
  return one?.kind === other?.kind;
}

type InWindow = Pick<Arrangement, "shown" | "loneAt">;

function targetAt(at: PartOfWindow, inWindow: InWindow, heldUri: DocumentUri): DropTarget {
  return at === partOf(inWindow, heldUri) ? HOME : { kind: "window", at };
}

export function targetInBar(part: number, inWindow: InWindow, heldUri: DocumentUri): DropTarget {
  const at = part < SIDE_PART ? "left" : part > 1 - SIDE_PART ? "right" : "full";
  return targetAt(at, inWindow, heldUri);
}

export function targetInWindow(part: number, inWindow: InWindow, heldUri: DocumentUri): DropTarget {
  const { shown } = inWindow;
  const isAlone = shown.length === 1 && shown[0] === heldUri;
  return isAlone ? HOME : targetInBar(part, inWindow, heldUri);
}

export function targetInPair(part: number, inWindow: InWindow, heldUri: DocumentUri): DropTarget {
  return targetAt(part < HALF ? "left" : "right", inWindow, heldUri);
}

export interface OrderInStash {
  readonly places: readonly DocumentUri[];
  readonly heldUri: DocumentUri;
}

export function targetInStash(index: number, { places, heldUri }: OrderInStash): DropTarget {
  const others = places.filter((uri) => uri !== heldUri);
  return places[index] === heldUri ? HOME : { kind: "stash", before: others[index] };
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
