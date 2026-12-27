import { easeTowards, easedPart, springTowards, type Moving } from "./motion.ts";
import { HEADER_HEIGHT, type SheetSize } from "./window-layout.ts";

export interface Stance extends SheetSize {
  readonly left: number;
  readonly top: number;
  readonly height: number;
  readonly zoom: number;
  readonly tilt: number;
}

interface SeenBox extends SheetSize {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly tilt: number;
}

const NEAR: Readonly<Record<keyof SeenBox, number>> = {
  left: 0.5,
  top: 0.5,
  width: 0.5,
  height: 0.5,
  whole: 0.5,
  paper: 0.5,
  notes: 0.5,
  tilt: 0.02,
};
const PARTS_OF_BOX = Object.keys(NEAR) as readonly (keyof SeenBox)[];

function seenBoxOf({ zoom, height, ...stance }: Stance): SeenBox {
  return { ...stance, width: stance.whole * zoom, height: height * zoom };
}

function stanceSeenAs({ width, height, ...box }: SeenBox): Stance {
  const zoom = width / box.whole;
  return { ...box, height: height / zoom, zoom };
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
  heightInPlace: number | undefined;
  laidOutZoom = 1;
  isPicture = false;
  isInPlace = false;
  isDropped = false;
  isReplacing = false;
  private compact = false;
  private drawn:
    | {
        readonly now: Stance;
        readonly laidOutZoom: number;
        readonly textHeight: number | undefined;
      }
    | undefined;
  private headerParts: HeaderParts | undefined;
  private speeds: Partial<Record<keyof SeenBox, number>> = {};

  constructor(element: HTMLElement) {
    this.element = element;
  }

  isDrawnAs(zoom: number, isPicture: boolean): boolean {
    return this.laidOutZoom === zoom && this.isPicture === isPicture;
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

  startAt(stance: Stance, downwards = 0): void {
    this.now = stance;
    this.speeds = { top: downwards };
  }

  layOutAs(stance: Stance): void {
    this.now = stance;
    this.speeds = { ...this.speeds, whole: 0, paper: 0, notes: 0 };
  }

  moveBy(across: number, down: number): void {
    const { now } = this;
    this.now = now && { ...now, left: now.left + across, top: now.top + down };
  }

  carry(before: Stance, after: Stance): void {
    const { now } = this;
    if (now?.zoom !== 1 || this.compact) {
      return;
    }
    this.now = {
      ...now,
      left: now.left + after.left - before.left,
      top: now.top + after.top - before.top,
      height: now.height + after.height - before.height,
      whole: now.whole + after.whole - before.whole,
      paper: now.paper + after.paper - before.paper,
      notes: now.notes + after.notes - before.notes,
    };
    this.heightInPlace = after.height;
  }

  jumpTo(goal: Stance): void {
    this.now = goal;
    this.heightInPlace = goal.height;
    this.speeds = {};
  }

  follow(goal: Stance, rate: number, seconds: number): boolean {
    const part = easedPart(seconds, rate);
    this.speeds = {};
    return this.moveBox(goal, (now, wanted, key) => easeTowards(now, wanted, part, NEAR[key]));
  }

  settle(goal: Stance, rate: number, seconds: number): boolean {
    return this.moveBox(goal, (now, wanted, key) => {
      const moving: Moving = { value: now, speed: this.speeds[key] ?? 0 };
      springTowards(moving, wanted, rate, seconds, NEAR[key]);
      this.speeds[key] = moving.speed;
      return moving.value;
    });
  }

  draw(): void {
    const { element, now, laidOutZoom, drawn } = this;
    if (!now) {
      return;
    }
    const { textHeight } = this;
    const isLaidOutAsBefore = drawn?.laidOutZoom === laidOutZoom && drawn.textHeight === textHeight;
    if (isLaidOutAsBefore && hasSameValues(drawn.now, now)) {
      return;
    }
    this.drawn = { now, laidOutZoom, textHeight };
    const { left, top, zoom, paper } = now;
    const { style } = element;
    const x = zoom === 1 ? Math.round(left) : left;
    const y = zoom === 1 ? Math.round(top) : top;
    const middle = (now.whole * zoom) / 2;
    const turn = `translateX(${middle}px) rotate(${now.tilt}deg) translateX(${-middle}px)`;
    const scale = zoom === 1 ? "" : ` scale(${zoom})`;
    style.transform = `translate(${x}px, ${y}px)${now.tilt === 0 ? "" : ` ${turn}`}${scale}`;
    const isSameBox =
      isLaidOutAsBefore &&
      (["whole", "paper", "notes", "height"] as const).every((key) => drawn.now[key] === now[key]);
    if (!isSameBox) {
      style.width = `${paper}px`;
      style.height = `${now.height}px`;
      style.setProperty("--notes-now", `${now.notes}px`);
      style.setProperty("--beyond-paper", `${now.whole - paper}px`);
    }
    if (!isSameBox || drawn.now.zoom !== now.zoom) {
      this.keepHeaderReadable(now);
    }
  }

  private get textHeight(): number | undefined {
    const { now, heightInPlace } = this;
    const isInPlace = now?.zoom === this.laidOutZoom && now.height === heightInPlace;
    return this.isPicture || isInPlace ? undefined : heightInPlace;
  }

  private moveBox(
    goal: Stance,
    move: (now: number, wanted: number, key: keyof SeenBox) => number,
  ): boolean {
    this.heightInPlace = goal.height;
    if (!this.now) {
      this.now = goal;
      return true;
    }
    const wanted = seenBoxOf(goal);
    const box: Record<keyof SeenBox, number> = { ...seenBoxOf(this.now) };
    for (const key of PARTS_OF_BOX) {
      box[key] = move(box[key], wanted[key], key);
    }
    const isMoving = PARTS_OF_BOX.some((key) => box[key] !== wanted[key]);
    this.now = isMoving ? stanceSeenAs(box) : goal;
    return isMoving;
  }

  private keepHeaderReadable({ paper, height, zoom }: Stance): void {
    const { laidOutZoom, textHeight } = this;
    const parts = this.findHeaderParts();
    if (!parts) {
      return;
    }
    const { top, header, below } = parts;
    const room = HEADER_HEIGHT / laidOutZoom;
    const isChangingSize = zoom !== laidOutZoom;
    const topHeight = `${room}px`;
    if (top.style.height !== topHeight) {
      top.style.height = topHeight;
    }
    const flex = textHeight === undefined ? "" : "none";
    if (below.style.flex !== flex) {
      below.style.flex = flex;
    }
    const belowHeight = textHeight === undefined ? "" : `${textHeight - room}px`;
    if (below.style.height !== belowHeight) {
      below.style.height = belowHeight;
    }
    const minHeight = isChangingSize && textHeight === undefined ? `${height}px` : "";
    if (below.style.minHeight !== minHeight) {
      below.style.minHeight = minHeight;
    }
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
