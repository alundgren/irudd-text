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

interface HeaderParts {
  readonly top: HTMLElement;
  readonly header: HTMLElement;
  readonly below: HTMLElement;
}

function hasSameValues<Values extends object>(one: Values, other: Values): boolean {
  return (Object.keys(one) as (keyof Values)[]).every((key) => one[key] === other[key]);
}

export class StandingSheet {
  readonly element: HTMLElement;
  now: Stance | undefined;
  laidOut: LaidOutAt = { zoom: 1, height: 0 };
  isPicture = false;
  isInPlace = false;
  private asleep = false;
  private compact = false;
  private drawn: { readonly now: Stance; readonly laidOut: LaidOutAt } | undefined;
  private headerParts: HeaderParts | undefined;
  private readonly speed = { left: 0, top: 0 };
  private isSpringing = false;

  constructor(element: HTMLElement) {
    this.element = element;
  }

  isDrawnAs({ zoom, height }: LaidOutAt, isPicture: boolean): boolean {
    const { laidOut } = this;
    return laidOut.zoom === zoom && laidOut.height === height && this.isPicture === isPicture;
  }

  get isAsleep(): boolean {
    return this.asleep;
  }

  setAsleep(isAsleep: boolean): void {
    if (this.asleep !== isAsleep) {
      this.asleep = isAsleep;
      this.element.toggleAttribute("data-asleep", isAsleep);
    }
  }

  get isCompact(): boolean {
    return this.compact;
  }

  setCompact(isCompact: boolean): void {
    if (this.compact !== isCompact) {
      this.compact = isCompact;
      this.element.toggleAttribute("data-compact", isCompact);
    }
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
    const { element, now, laidOut, drawn } = this;
    if (!now) {
      return;
    }
    const isLaidOutAsBefore = drawn !== undefined && hasSameValues(drawn.laidOut, laidOut);
    if (isLaidOutAsBefore && hasSameValues(drawn.now, now)) {
      return;
    }
    this.drawn = { now, laidOut };
    const { left, top, zoom, paper } = now;
    const { style } = element;
    const x = zoom === 1 ? Math.round(left) : left;
    const y = zoom === 1 ? Math.round(top) : top;
    const middle = (now.whole * zoom) / 2;
    const turn = `translateX(${middle}px) rotate(${now.tilt}deg) translateX(${-middle}px)`;
    const scale = zoom === 1 ? "" : ` scale(${zoom})`;
    style.transform = `translate(${x}px, ${y}px)${now.tilt === 0 ? "" : ` ${turn}`}${scale}`;
    const isSameSize =
      isLaidOutAsBefore &&
      (["zoom", "whole", "paper", "notes"] as const).every((key) => drawn.now[key] === now[key]);
    if (!isSameSize) {
      style.width = `${paper}px`;
      style.height = `${laidOut.height}px`;
      style.setProperty("--notes-now", `${now.notes}px`);
      style.setProperty("--beyond-paper", `${now.whole - paper}px`);
      this.keepHeaderReadable(paper, zoom);
    }
  }

  private spring(key: "left" | "top", from: number, goal: number, seconds: number): number {
    const moving = { ...still(from), speed: this.speed[key] };
    springTowards(moving, goal, SLIDING, seconds);
    this.speed[key] = moving.speed;
    return moving.value;
  }

  private keepHeaderReadable(paper: number, zoom: number): void {
    const { laidOut } = this;
    const parts = this.findHeaderParts();
    if (!parts) {
      return;
    }
    const { top, header, below } = parts;
    const room = HEADER_HEIGHT / laidOut.zoom;
    const isChangingSize = zoom !== laidOut.zoom;
    top.style.height = `${room}px`;
    below.style.minHeight = isChangingSize ? `${laidOut.height}px` : "";
    below.style.transform = isChangingSize ? `translateY(${HEADER_HEIGHT / zoom - room}px)` : "";
    header.style.width = `${paper * zoom}px`;
    header.style.transform = zoom === 1 ? "" : `scale(${1 / zoom})`;
  }

  private findHeaderParts(): HeaderParts | undefined {
    if (!this.headerParts || !this.headerParts.header.isConnected) {
      const top = this.element.querySelector<HTMLElement>("[data-sheet-top]");
      const header = top?.querySelector<HTMLElement>("header");
      const below = this.element.querySelector<HTMLElement>("[data-sheet-below]");
      this.headerParts = top && header && below ? { top, header, below } : undefined;
    }
    return this.headerParts;
  }
}
