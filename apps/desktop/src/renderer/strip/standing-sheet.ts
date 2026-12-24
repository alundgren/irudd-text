import { easeTowards } from "./motion.ts";
import { HEADER_HEIGHT, type SheetSize } from "./strip-layout.ts";

const NEAR = 0.2;
const NEAR_ZOOM = 0.0004;
const NEAR_TILT = 0.02;

export interface Stance extends SheetSize {
  readonly left: number;
  readonly top: number;
  readonly zoom: number;
  readonly tilt: number;
}

export interface LaidOutAt {
  readonly zoom: number;
  readonly height: number;
}

export class StandingSheet {
  readonly element: HTMLElement;
  now: Stance | undefined;
  laidOut: LaidOutAt = { zoom: 1, height: 0 };
  isPicture = false;

  constructor(element: HTMLElement) {
    this.element = element;
  }

  easeTo(goal: Stance, part: number): boolean {
    const { now } = this;
    if (!now) {
      this.now = goal;
      return true;
    }
    const ease = (key: keyof Stance, near: number): number =>
      now[key] === goal[key] ? goal[key] : easeTowards(now[key], goal[key], part, near);
    this.now = {
      left: ease("left", NEAR),
      top: ease("top", NEAR),
      whole: ease("whole", NEAR),
      paper: ease("paper", NEAR),
      notes: ease("notes", NEAR),
      zoom: ease("zoom", NEAR_ZOOM),
      tilt: ease("tilt", NEAR_TILT),
    };
    return (Object.keys(goal) as (keyof Stance)[]).some((key) => this.now?.[key] !== goal[key]);
  }

  draw(stripLeft: number, lift: number): void {
    const { element, now, laidOut } = this;
    if (!now) {
      return;
    }
    const { zoom, paper } = now;
    const left = stripLeft + now.left;
    const { style } = element;
    style.width = `${paper}px`;
    style.height = `${laidOut.height}px`;
    style.setProperty("--notes-now", `${now.notes}px`);
    style.setProperty("--beyond-paper", `${now.whole - paper}px`);
    const x = zoom === 1 ? Math.round(left) : left;
    const y = zoom === 1 ? Math.round(now.top + lift) : now.top + lift;
    const middle = (now.whole * zoom) / 2;
    const turn = `translateX(${middle}px) rotate(${now.tilt}deg) translateX(${-middle}px)`;
    style.transform = `translate(${x}px, ${y}px) ${now.tilt === 0 ? "" : turn} scale(${zoom})`;
    this.keepHeaderReadable(paper, zoom);
  }

  private keepHeaderReadable(paper: number, zoom: number): void {
    const { element, laidOut } = this;
    const top = element.querySelector<HTMLElement>("[data-sheet-top]");
    const header = top?.querySelector<HTMLElement>("header");
    const below = element.querySelector<HTMLElement>("[data-sheet-below]");
    if (!top || !header || !below) {
      return;
    }
    const room = HEADER_HEIGHT / laidOut.zoom;
    const isBetweenViews = zoom !== laidOut.zoom;
    top.style.height = `${room}px`;
    below.style.minHeight = isBetweenViews ? `${laidOut.height}px` : "";
    below.style.transform = isBetweenViews ? `translateY(${HEADER_HEIGHT / zoom - room}px)` : "";
    header.style.width = `${paper * zoom}px`;
    header.style.transform = `scale(${1 / zoom})`;
  }
}
