export const SCROLLBAR_WIDTH_PX = 11;
export const NOTICE_AIR_PX = 13;
export const PAPER_CLEARANCE_PX = SCROLLBAR_WIDTH_PX + NOTICE_AIR_PX;
export const DEFAULT_DESK_INSET_PX = 34;
export const NOTICE_CARD_MAX_WIDTH_PX = 320;
export const MIN_NOTICE_WIDTH_PX = 180;
export const MIN_EDGE_ROOM_PX = 16;
export const MIN_NOTICE_HEIGHT_PX = 120;
export const OBSTACLE_GAP_PX = 10;

export interface RectLike {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface NoticePlacement {
  readonly right: number;
  readonly bottom: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
}

export function placeNoticesInDesk({
  desk,
  rightmostPaper,
  obstacles,
}: {
  readonly desk: RectLike;
  readonly rightmostPaper: RectLike | undefined;
  readonly obstacles: readonly RectLike[];
}): NoticePlacement {
  const rawRight =
    rightmostPaper === undefined
      ? DEFAULT_DESK_INSET_PX
      : Math.max(
          PAPER_CLEARANCE_PX,
          Math.round(desk.right - rightmostPaper.right + PAPER_CLEARANCE_PX),
        );
  const baseBottom =
    rightmostPaper === undefined
      ? DEFAULT_DESK_INSET_PX
      : Math.max(
          PAPER_CLEARANCE_PX,
          Math.round(desk.bottom - rightmostPaper.bottom + PAPER_CLEARANCE_PX),
        );

  const availableWidth =
    rightmostPaper === undefined
      ? desk.width - 2 * DEFAULT_DESK_INSET_PX
      : rightmostPaper.width - 2 * PAPER_CLEARANCE_PX;
  const maxWidth = Math.min(
    NOTICE_CARD_MAX_WIDTH_PX,
    Math.max(
      MIN_NOTICE_WIDTH_PX,
      Math.min(Math.round(availableWidth), Math.round(desk.width - 2 * MIN_EDGE_ROOM_PX)),
    ),
  );
  const maxAllowedRight = Math.max(
    MIN_EDGE_ROOM_PX,
    Math.round(desk.width - maxWidth - MIN_EDGE_ROOM_PX),
  );
  const right = Math.min(rawRight, maxAllowedRight);

  const cardRight = desk.right - right;
  const cardLeft = cardRight - maxWidth;

  let bottom = baseBottom;
  for (const obstacle of obstacles) {
    if (obstacle.width <= 0 || obstacle.height <= 0) {
      continue;
    }
    const overlapsHorizontally = obstacle.right > cardLeft && obstacle.left < cardRight;
    if (!overlapsHorizontally) {
      continue;
    }
    const obstacleTopFromBottom = Math.round(desk.bottom - obstacle.top);
    if (obstacleTopFromBottom > bottom - OBSTACLE_GAP_PX) {
      bottom = Math.max(bottom, obstacleTopFromBottom + OBSTACLE_GAP_PX);
    }
  }

  const maxBottom = Math.max(baseBottom, Math.round(desk.height - 64));
  const clampedBottom = Math.min(bottom, maxBottom);
  const maxHeight = Math.max(
    MIN_NOTICE_HEIGHT_PX,
    Math.round(desk.height - clampedBottom - MIN_EDGE_ROOM_PX),
  );
  return {
    right,
    bottom: clampedBottom,
    maxWidth,
    maxHeight,
  };
}
