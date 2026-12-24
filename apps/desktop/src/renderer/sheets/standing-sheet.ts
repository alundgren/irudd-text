import { SLIDING, easeTowards, springTowards, still } from "./motion.ts";
import { HEADER_HEIGHT, type SheetSize } from "./window-layout.ts";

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
  private readonly speed = { left: 0, top: 0 };
  private isSpringing = false;

  constructor(element: HTMLElement) {
    this.element = element;
  }

  isDrawnAs({ zoom, height }: LaidOutAt, isPicture: boolean): boolean {
    const { laidOut } = this;
    return laidOut.zoom === zoom && laidOut.height === height && this.isPicture === isPicture;
  }

  letSpring(): void {
    this.isSpringing = true;
    Object.assign(this.speed, { left: 0, top: 0 });
  }

  stopSpringing(): void {
    this.isSpringing = false;
  }

  moveSideways(distance: number): void {
    this.now = this.now && { ...this.now, left: this.now.left + distance };
  }

  easeTo(goal: Stance, part: number, seconds: number): boolean {
    const { now } = this;
    if (!now) {
      this.now = goal;
      return true;
    }
    this.isSpringing &&= part < 1;
    const ease = (key: keyof Stance, near: number): number =>
      now[key] === goal[key] ? goal[key] : easeTowards(now[key], goal[key], part, near);
    const move = (key: "left" | "top"): number =>
      this.isSpringing ? this.spring(key, now[key], goal[key], seconds) : ease(key, NEAR);
    this.now = {
      left: move("left"),
      top: move("top"),
      whole: ease("whole", NEAR),
      paper: ease("paper", NEAR),
      notes: ease("notes", NEAR),
      zoom: ease("zoom", NEAR_ZOOM),
      tilt: ease("tilt", NEAR_TILT),
    };
    const isMoving = (Object.keys(goal) as (keyof Stance)[]).some(
      (key) => this.now?.[key] !== goal[key],
    );
    this.isSpringing &&= isMoving;
    return isMoving;
  }

  draw(): void {
    const { element, now, laidOut } = this;
    if (!now) {
      return;
    }
    const { left, top, zoom, paper } = now;
    const { style } = element;
    style.width = `${paper}px`;
    style.height = `${laidOut.height}px`;
    style.setProperty("--notes-now", `${now.notes}px`);
    style.setProperty("--beyond-paper", `${now.whole - paper}px`);
    const x = zoom === 1 ? Math.round(left) : left;
    const y = zoom === 1 ? Math.round(top) : top;
    const middle = (now.whole * zoom) / 2;
    const turn = `translateX(${middle}px) rotate(${now.tilt}deg) translateX(${-middle}px)`;
    style.transform = `translate(${x}px, ${y}px) ${now.tilt === 0 ? "" : turn} scale(${zoom})`;
    this.keepHeaderReadable(paper, zoom);
  }

  private spring(key: "left" | "top", from: number, goal: number, seconds: number): number {
    const moving = { ...still(from), speed: this.speed[key] };
    springTowards(moving, goal, SLIDING, seconds);
    this.speed[key] = moving.speed;
    return moving.value;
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
    const isChangingSize = zoom !== laidOut.zoom;
    top.style.height = `${room}px`;
    below.style.minHeight = isChangingSize ? `${laidOut.height}px` : "";
    below.style.transform = isChangingSize ? `translateY(${HEADER_HEIGHT / zoom - room}px)` : "";
    header.style.width = `${paper * zoom}px`;
    header.style.transform = `scale(${1 / zoom})`;
  }
}
