import type { DocumentUri } from "@irudd-text/core";
import type { Spot } from "./strip-layout.ts";
import type { DropTarget, Place, Side } from "./strip-model.ts";

const EDGE = 26;
const LARGEST_EDGE_PART = 0.2;
const STAYS_FOR = 12;

export interface DropZone {
  readonly target: DropTarget;
  readonly to: number;
}

const HOME: DropTarget = { kind: "home" };

export function isSameTarget(one: DropTarget | undefined, other: DropTarget | undefined): boolean {
  if (one?.kind === "between" && other?.kind === "between") {
    return one.index === other.index;
  }
  if (one?.kind === "beside" && other?.kind === "beside") {
    return one.uri === other.uri && one.side === other.side;
  }
  return one?.kind === other?.kind;
}

export function dropZones(
  places: readonly Place[],
  spots: readonly Spot[],
  heldUri: DocumentUri,
): readonly DropZone[] {
  const isHeldAlone = (index: number): boolean => {
    const place = places[index];
    return place?.length === 1 && place[0].uri === heldUri;
  };
  const between = (index: number): DropTarget =>
    isHeldAlone(index) || isHeldAlone(index - 1) ? HOME : { kind: "between", index };
  const zones = places.flatMap((place, index): readonly DropZone[] => {
    const { left, width } = spots[index] ?? { left: 0, width: 0 };
    const right = left + width;
    const middle = left + width / 2;
    const edge = Math.min(EDGE, width * LARGEST_EDGE_PART);
    const mate = place.find((sheet) => sheet.uri !== heldUri);
    if (!mate) {
      return [{ target: HOME, to: right }];
    }
    const beside = (side: Side): DropTarget => ({ kind: "beside", uri: mate.uri, side });
    const before = { target: between(index), to: left + edge };
    if (place.length === 1) {
      return [
        before,
        { target: beside("left"), to: middle },
        { target: beside("right"), to: right - edge },
      ];
    }
    if (!place.some((sheet) => sheet.uri === heldUri)) {
      return [{ target: between(index), to: middle }];
    }
    const seam = left + width * (place[0].shareWithNext ?? 0.5);
    return place[1] === mate
      ? [
          before,
          { target: HOME, to: (seam + right) / 2 },
          { target: beside("right"), to: right - edge },
        ]
      : [
          before,
          { target: beside("left"), to: (left + seam) / 2 },
          { target: HOME, to: right - edge },
        ];
  });
  return [...zones, { target: between(places.length), to: Infinity }];
}

export function targetAt(
  zones: readonly DropZone[],
  x: number,
  current?: DropTarget,
): DropTarget | undefined {
  const starts = zones.map((_, index) => zones[index - 1]?.to ?? -Infinity);
  const held = zones.find(
    ({ target, to }, index) =>
      current !== undefined &&
      isSameTarget(target, current) &&
      x >= (starts[index] ?? 0) - STAYS_FOR &&
      x < to + STAYS_FOR,
  );
  return (held ?? zones.find(({ to }) => x < to))?.target;
}
