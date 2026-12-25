import { describe, expect, it } from "vite-plus/test";
import {
  CLOSEST_ZOOM,
  WHOLE_PAGE,
  Lens,
  pinchedZoom,
  steppedZoom,
  zoomAround,
} from "../apps/desktop/src/renderer/sheets/lens.ts";

const ROOM = { width: 1_000, height: 600 };

describe("zooming a close-up", () => {
  it("keeps what is under the pointer under the pointer", () => {
    const at = { x: 700, y: 200 };
    const once = zoomAround(WHOLE_PAGE, 2, at, ROOM);
    const twice = zoomAround(once, 3, at, ROOM);

    for (const { zoom, left, top } of [once, twice]) {
      expect((at.x - left) / zoom).toBeCloseTo(700);
      expect((at.y - top) / zoom).toBeCloseTo(200);
    }
  });

  it("never shows anything beside the page, and stops at its own size and at the closest", () => {
    const corner = zoomAround(WHOLE_PAGE, 3, { x: 1_000, y: 600 }, ROOM);
    expect(zoomAround(corner, 2, { x: 0, y: 0 }, ROOM)).toEqual({
      zoom: 2,
      left: -1_000,
      top: -600,
    });
    expect(zoomAround(corner, 0.2, { x: 500, y: 300 }, ROOM).zoom).toBe(1);
    expect(zoomAround(corner, 99, { x: 500, y: 300 }, ROOM).zoom).toBe(CLOSEST_ZOOM);
  });

  it("goes no further for one step of a mouse wheel than for a firm pinch", () => {
    expect(pinchedZoom(1, -120)).toBeCloseTo(pinchedZoom(1, -24));
    expect(pinchedZoom(pinchedZoom(2, -5), 5)).toBeCloseTo(2);
    expect(steppedZoom(steppedZoom(1, 1), -1)).toBe(1);
  });

  it("gives back what it had no room to move, for the page to scroll", () => {
    const lens = new Lens();
    expect(lens.moveBy(0, 80, ROOM)).toEqual({ x: 0, y: 80 });

    lens.zoomTo(2, { x: 0, y: 0 }, ROOM);
    expect(lens.moveBy(30, 550, ROOM)).toEqual({ x: 0, y: 0 });
    expect(lens.moveBy(0, 80, ROOM)).toEqual({ x: 0, y: 30 });
  });

  it("stops easing once stayFilled leaves the view unchanged", () => {
    const lens = new Lens();
    lens.stayFilled(ROOM);
    expect(lens.ease(0.25)).toBe(false);
    expect(lens.isAway).toBe(true);
  });
});
