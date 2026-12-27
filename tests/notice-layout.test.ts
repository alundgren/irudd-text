import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_DESK_INSET_PX,
  NOTICE_CARD_MAX_WIDTH_PX,
  OBSTACLE_GAP_PX,
  PAPER_CLEARANCE_PX,
  placeNoticesInDesk,
  type RectLike,
} from "../apps/desktop/src/renderer/app/notice-layout.ts";

function rect(left: number, top: number, width: number, height: number): RectLike {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

describe("lower-right notice placement", () => {
  const desk = rect(0, 46, 1200, 754);

  it("uses the default 34px desk inset when no sheet is open", () => {
    expect(placeNoticesInDesk({ desk, rightmostPaper: undefined, obstacles: [] })).toEqual({
      right: DEFAULT_DESK_INSET_PX,
      bottom: DEFAULT_DESK_INSET_PX,
      maxWidth: NOTICE_CARD_MAX_WIDTH_PX,
      maxHeight: 754 - DEFAULT_DESK_INSET_PX - 16,
    });
  });

  it("clears both scrollbars with 34px total inset on a standard sheet", () => {
    const paper = rect(10, 56, 1180, 734);
    expect(placeNoticesInDesk({ desk, rightmostPaper: paper, obstacles: [] })).toEqual({
      right: 10 + PAPER_CLEARANCE_PX,
      bottom: 10 + PAPER_CLEARANCE_PX,
      maxWidth: NOTICE_CARD_MAX_WIDTH_PX,
      maxHeight: 754 - (10 + PAPER_CLEARANCE_PX) - 16,
    });
  });

  it("shifts left of open answer notes beside the rightmost paper", () => {
    const paperBesideNotes = rect(10, 56, 860, 734);
    const placed = placeNoticesInDesk({
      desk,
      rightmostPaper: paperBesideNotes,
      obstacles: [],
    });
    expect(placed.right).toBe(1200 - 870 + PAPER_CLEARANCE_PX);
    expect(placed.bottom).toBe(34);
    expect(placed.maxWidth).toBe(NOTICE_CARD_MAX_WIDTH_PX);
  });

  it("narrows the card to fit inside a narrow paper sheet", () => {
    const smallDesk = rect(0, 46, 300, 554);
    const narrowPaper = rect(10, 56, 260, 534);
    expect(
      placeNoticesInDesk({ desk: smallDesk, rightmostPaper: narrowPaper, obstacles: [] }),
    ).toEqual({
      right: 30 + PAPER_CLEARANCE_PX,
      bottom: 10 + PAPER_CLEARANCE_PX,
      maxWidth: 260 - 2 * PAPER_CLEARANCE_PX,
      maxHeight: 554 - (10 + PAPER_CLEARANCE_PX) - 16,
    });
  });

  it("lifts above an overlapping composer and ignores distant obstacles", () => {
    const paper = rect(10, 56, 1180, 734);
    const centeredComposer = rect(310, 660, 580, 120);
    const lifted = placeNoticesInDesk({
      desk,
      rightmostPaper: paper,
      obstacles: [centeredComposer],
    });
    expect(lifted.bottom).toBe(desk.bottom - centeredComposer.top + OBSTACLE_GAP_PX);

    const farLeftObstacle = rect(20, 660, 200, 120);
    const unlifted = placeNoticesInDesk({
      desk,
      rightmostPaper: paper,
      obstacles: [farLeftObstacle],
    });
    expect(unlifted.bottom).toBe(34);
  });

  it("keeps 24px scrollbar clearance in close-up mode", () => {
    const closeUpPaper = rect(0, 46, 1200, 754);
    expect(placeNoticesInDesk({ desk, rightmostPaper: closeUpPaper, obstacles: [] })).toEqual({
      right: PAPER_CLEARANCE_PX,
      bottom: PAPER_CLEARANCE_PX,
      maxWidth: NOTICE_CARD_MAX_WIDTH_PX,
      maxHeight: 754 - PAPER_CLEARANCE_PX - 16,
    });
  });
});
