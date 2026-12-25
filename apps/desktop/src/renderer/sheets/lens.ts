import type { Point } from "@irudd-text/authority";
import { easeTowards } from "./motion.ts";
import type { Size } from "./window-layout.ts";

export const CLOSEST_ZOOM = 8;
const STEP_CLOSER = 1.25;
const CLOSER_PER_PIXEL = 0.01;
const MOST_PIXELS_AT_ONCE = 24;
const NEAR = 0.2;
const NEAR_ZOOM = 0.0005;

export interface LensView {
  readonly zoom: number;
  readonly left: number;
  readonly top: number;
}

export const WHOLE_PAGE: LensView = { zoom: 1, left: 0, top: 0 };

function isSameView(one: LensView, other: LensView): boolean {
  return one.zoom === other.zoom && one.left === other.left && one.top === other.top;
}

function keepFilled({ zoom, left, top }: LensView, size: Size): LensView {
  const inside = (at: number, room: number): number => Math.min(0, Math.max(room * (1 - zoom), at));
  return { zoom, left: inside(left, size.width), top: inside(top, size.height) };
}

export function zoomAround(view: LensView, wanted: number, at: Point, size: Size): LensView {
  const zoom = Math.max(1, Math.min(CLOSEST_ZOOM, wanted));
  const grown = zoom / view.zoom;
  return keepFilled(
    { zoom, left: at.x - (at.x - view.left) * grown, top: at.y - (at.y - view.top) * grown },
    size,
  );
}

export function pinchedZoom(zoom: number, pixels: number): number {
  const turned = Math.max(-MOST_PIXELS_AT_ONCE, Math.min(MOST_PIXELS_AT_ONCE, pixels));
  return zoom * Math.exp(-turned * CLOSER_PER_PIXEL);
}

export function steppedZoom(zoom: number, direction: 1 | -1): number {
  const stepped = zoom * STEP_CLOSER ** direction;
  return stepped < Math.sqrt(STEP_CLOSER) ? 1 : stepped;
}

export class Lens {
  private goal = WHOLE_PAGE;
  private now = WHOLE_PAGE;

  get zoom(): number {
    return this.goal.zoom;
  }

  get isAway(): boolean {
    return isSameView(this.now, WHOLE_PAGE);
  }

  zoomTo(zoom: number, at: Point, size: Size): void {
    this.goal = zoomAround(this.goal, zoom, at, size);
  }

  moveBy(across: number, down: number, size: Size): Point {
    const { zoom, left, top } = this.goal;
    const before = { left, top };
    this.goal = keepFilled({ zoom, left: left - across, top: top - down }, size);
    const moved = { x: before.left - this.goal.left, y: before.top - this.goal.top };
    this.now = { ...this.now, left: this.now.left - moved.x, top: this.now.top - moved.y };
    return { x: across - moved.x, y: down - moved.y };
  }

  lookAt(middle: Point, size: Size): void {
    const { zoom } = this.goal;
    const left = size.width * (0.5 - middle.x * zoom);
    const top = size.height * (0.5 - middle.y * zoom);
    this.goal = keepFilled({ zoom, left, top }, size);
  }

  stayFilled(size: Size): void {
    const next = keepFilled(this.goal, size);
    if (!isSameView(next, this.goal)) {
      this.goal = next;
    }
  }

  putAway(): void {
    this.goal = WHOLE_PAGE;
  }

  cornerOf(page: HTMLElement): Point {
    const { left, top } = page.getBoundingClientRect();
    return { x: left - this.now.left, y: top - this.now.top };
  }

  ease(part: number): boolean {
    const { goal, now } = this;
    if (isSameView(now, goal)) {
      this.now = goal;
      return false;
    }
    const next = {
      zoom: easeTowards(now.zoom, goal.zoom, part, NEAR_ZOOM),
      left: easeTowards(now.left, goal.left, part, NEAR),
      top: easeTowards(now.top, goal.top, part, NEAR),
    };
    const isThere = isSameView(next, goal);
    this.now = isThere ? goal : next;
    return true;
  }

  draw(page: HTMLElement): void {
    const { zoom, left, top } = this.now;
    page.style.transform = this.isAway ? "" : `translate(${left}px, ${top}px) scale(${zoom})`;
  }
}
