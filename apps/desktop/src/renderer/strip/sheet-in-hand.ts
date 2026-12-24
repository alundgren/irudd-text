import type { DocumentUri } from "@irudd-text/core";
import { isSameTarget, targetAt, type DropZone } from "./drop-zones.ts";
import type { DropTarget } from "./strip-model.ts";

const HOLE_WAITS_MS = 130;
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
  readonly wasInOverview: boolean;
  readonly grabbedAt: { readonly x: number; readonly y: number };
  readonly point: HandPoint;
  readonly zones: readonly DropZone[];
  readonly onTarget: () => void;
}

export class SheetInHand {
  readonly uri: DocumentUri;
  readonly isNew: boolean;
  readonly wasInOverview: boolean;
  readonly grabbedAt: { readonly x: number; readonly y: number };
  point: HandPoint;
  wanted: DropTarget | undefined;
  target: DropTarget | undefined;
  private readonly options: SheetInHandOptions;
  private isArmed: boolean;
  private speed = 0;
  private holeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SheetInHandOptions) {
    this.options = options;
    this.uri = options.uri;
    this.isNew = options.isNew;
    this.wasInOverview = options.wasInOverview;
    this.grabbedAt = options.grabbedAt;
    this.point = options.point;
    this.isArmed = options.wasInOverview || options.isNew;
  }

  get tilt(): number {
    return Math.max(-LARGEST_TILT, Math.min(LARGEST_TILT, this.speed * TILT_PER_SPEED));
  }

  moveTo(point: HandPoint, stripLeft: number): void {
    const elapsed = Math.max(1, point.atMs - this.point.atMs);
    this.speed += ((point.x - this.point.x) / elapsed - this.speed) * 0.3;
    this.point = point;
    this.aim(stripLeft);
  }

  aim(stripLeft: number): void {
    this.want(this.targetUnderHand(stripLeft));
  }

  slowDown(seconds: number): boolean {
    this.speed *= Math.exp(-SPEED_FADES * seconds);
    if (Math.abs(this.speed) < STILL) {
      this.speed = 0;
    }
    return this.speed !== 0;
  }

  letGo(): void {
    clearTimeout(this.holeTimer);
  }

  private targetUnderHand(stripLeft: number): DropTarget | undefined {
    const { x, y, isOverList } = this.point;
    if (isOverList) {
      return this.isNew ? undefined : { kind: "off" };
    }
    const { point: start } = this.options;
    this.isArmed ||= Math.hypot(x - start.x, y - start.y) > ARMED_AFTER;
    return this.isArmed
      ? targetAt(this.options.zones, x - stripLeft, this.wanted)
      : { kind: "home" };
  }

  private want(target: DropTarget | undefined): void {
    const isFresh = !isSameTarget(target, this.wanted);
    const isWaitingForHole =
      target?.kind === "beside" &&
      !(this.target?.kind === "beside" && this.target.uri === target.uri);
    this.wanted = target;
    if (!isWaitingForHole) {
      clearTimeout(this.holeTimer);
      this.holeTimer = undefined;
      this.target = target;
      return;
    }
    if (isFresh || this.holeTimer === undefined || Math.abs(this.speed) > TOO_FAST_TO_AIM) {
      clearTimeout(this.holeTimer);
      this.holeTimer = setTimeout(() => {
        this.target = this.wanted;
        this.options.onTarget();
      }, HOLE_WAITS_MS);
    }
  }
}
