import type { DocumentUri } from "@irudd-text/core";
import { StashEdge, isSameTarget, type DropTarget } from "./drop-targets.ts";

const WINDOW_WAITS_MS = 130;
const TOO_FAST_TO_AIM = 0.6;
const ARMED_AFTER = 45;
const TILT_PER_SPEED = 2.4;
const LARGEST_TILT = 4;
const SPEED_FADES = 9;
const STILL = 0.01;

export interface HandPoint {
  readonly x: number;
  readonly y: number;
  readonly atMs: number;
  readonly isOverList: boolean;
}

export interface SheetInHandOptions {
  readonly uri: DocumentUri;
  readonly isNew: boolean;
  readonly grabbedAt: { readonly x: number; readonly y: number };
  readonly point: HandPoint;
  readonly aimAt: (hand: SheetInHand) => DropTarget;
  readonly onTarget: () => void;
}

export class SheetInHand {
  readonly uri: DocumentUri;
  readonly isNew: boolean;
  readonly isFromList: boolean;
  readonly grabbedAt: { readonly x: number; readonly y: number };
  readonly stashEdge: StashEdge;
  point: HandPoint;
  wanted: DropTarget | undefined;
  target: DropTarget | undefined;
  private readonly options: SheetInHandOptions;
  private hasTravelled: boolean;
  private speed = 0;
  private waiting: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SheetInHandOptions) {
    this.options = options;
    this.uri = options.uri;
    this.isNew = options.isNew;
    this.isFromList = options.isNew || options.point.isOverList;
    this.grabbedAt = options.grabbedAt;
    this.point = options.point;
    this.stashEdge = new StashEdge(options.point.y);
    this.hasTravelled = this.isFromList;
    this.aim();
  }

  get tilt(): number {
    return Math.max(-LARGEST_TILT, Math.min(LARGEST_TILT, this.speed * TILT_PER_SPEED));
  }

  moveTo(point: HandPoint): void {
    const elapsed = Math.max(1, point.atMs - this.point.atMs);
    this.speed += ((point.x - this.point.x) / elapsed - this.speed) * 0.3;
    this.point = point;
    this.aim();
  }

  aim(): void {
    const { x, y, isOverList } = this.point;
    const { point: start } = this.options;
    this.hasTravelled ||= Math.hypot(x - start.x, y - start.y) > ARMED_AFTER;
    if (isOverList) {
      this.want(this.isFromList ? undefined : { kind: "off" });
      return;
    }
    const target = this.options.aimAt(this);
    const isTooSoon = target.kind === "window" && !this.hasTravelled;
    this.want(isTooSoon ? { kind: "home" } : target);
  }

  slowDown(seconds: number): boolean {
    this.speed *= Math.exp(-SPEED_FADES * seconds);
    if (Math.abs(this.speed) < STILL) {
      this.speed = 0;
    }
    return this.speed !== 0;
  }

  letGo(): void {
    clearTimeout(this.waiting);
  }

  private want(target: DropTarget | undefined): void {
    const isFresh = !isSameTarget(target, this.wanted);
    const needsAim = target?.kind === "window" && this.target?.kind !== "window";
    this.wanted = target;
    if (!needsAim) {
      clearTimeout(this.waiting);
      this.waiting = undefined;
      this.target = target;
      return;
    }
    if (isFresh || this.waiting === undefined || Math.abs(this.speed) > TOO_FAST_TO_AIM) {
      clearTimeout(this.waiting);
      this.waiting = setTimeout(() => {
        this.target = this.wanted;
        this.options.onTarget();
      }, WINDOW_WAITS_MS);
    }
  }
}
