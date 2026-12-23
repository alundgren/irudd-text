import type { SheetWidth } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Store } from "../shared/store.ts";
import {
  SETTLING,
  SLIDING,
  THROW_FRICTION,
  easeTowards,
  easedPart,
  frameSeconds,
  glideWithin,
  springTowards,
  still,
  type Moving,
} from "./motion.ts";
import { SidewaysWheel } from "./sideways-wheel.ts";
import {
  FAR_ZOOM,
  HEADER_HEIGHT,
  LARGEST_ZOOM,
  NOTES_WIDTH,
  ROOM_ABOVE,
  SIDE_ROOM,
  sheetHeight,
  sizeOfSheet,
  widthsInWindow,
  zoomShowingAll,
  type Share,
  type SheetContent,
  type Size,
} from "./strip-layout.ts";
import { moveSheet, setWidth, type Sheet, type StripState } from "./strip-model.ts";
import {
  indexAtDrop,
  placeStrip,
  restAround,
  restNear,
  shiftToShow,
  whereStripRests,
  within,
  type PlacedStrip,
} from "./strip-rest.ts";

const NEW_SHEET_RISE = 16;
const LARGEST_TILT_DEGREES = 1.4;
const TILT_PER_SPEED = 0.0011;
const CARRY_EDGE = 70;
const WIDEN_EDGE = 26;
const EDGE_SPEED = 900;
const WIDTH_CATCH = 12;
const PULL_PAST_EDGE = 0.35;
const FASTEST_THROW = 5_000;
const SHORTEST_THROW = 40;
const LANDING_SPEED = 60;
const SMALLEST_OF_ALL = 0.9;
const ALMOST_ALL = 1.03;
const NEAR_NORMAL = 0.09;
const NORMAL_AFTER_MS = 160;
const ZOOM_IS_THERE = 0.0008;
const ZOOM_STEP = 1.25;
const SHEETS_REDRAWN_PER_FRAME = 2;

export interface CaughtWidth {
  readonly width: Share;
  readonly left: number;
}

export interface StageView {
  readonly heldUri: DocumentUri | undefined;
  readonly isFar: boolean;
  readonly showsAll: boolean;
  readonly isNormalSize: boolean;
  readonly caught: CaughtWidth | undefined;
}

export interface Scroller {
  readonly element: HTMLElement;
  readonly scrollTop: () => number;
  readonly scrollTo: (top: number) => void;
}

export interface StageOptions {
  readonly strip: Store<StripState>;
  readonly contentOf: (sheet: Sheet) => SheetContent;
  readonly scrollerAt: (clientX: number, clientY: number) => Scroller | undefined;
  readonly showAsPicture: (uri: DocumentUri, isPicture: boolean) => void;
  readonly isCalm: () => boolean;
  readonly onRested: () => void;
}

interface StandingSheet {
  readonly element: HTMLElement;
  readonly offset: Moving;
  readonly rise: Moving;
  readonly lift: Moving;
}

interface SheetSizes {
  whole: number;
  notes: number;
  wholeGoal: number;
  notesGoal: number;
  contentHeight: number;
  steadyHeight: number | undefined;
  isPicture: boolean;
}

interface HeldPoint {
  readonly uri: DocumentUri;
  readonly part: number;
  readonly at: Moving;
  goal: number;
}

interface HeldLine {
  readonly scroller: Scroller;
  readonly line: number;
  readonly below: number;
}

interface CarriedSheet {
  readonly uri: DocumentUri;
  readonly grabbedAt: number;
  pointerX: number;
}

interface WidenedSheet {
  readonly uri: DocumentUri;
  readonly grabbedAt: number;
  pointerX: number;
  width: SheetWidth;
}

interface PlaceToReturnTo {
  readonly uri: DocumentUri;
  readonly left: number;
  readonly zoom: number;
}

export class Stage {
  readonly view = new Store<StageView>({
    heldUri: undefined,
    isFar: false,
    showsAll: false,
    isNormalSize: true,
    caught: undefined,
  });
  private readonly options: StageOptions;
  private readonly standing = new Map<DocumentUri, StandingSheet>();
  private readonly sizes = new Map<DocumentUri, SheetSizes>();
  private readonly frameListeners = new Set<() => void>();
  private readonly bounce = still();
  private readonly wheel = new SidewaysWheel({
    move: (distance, isFine) => this.panBy(distance, isFine),
    catchRest: (direction, reach) => this.moveToRest(direction, reach),
  });
  private window: Size = { width: 1_200, height: 800 };
  private strip: StripState | undefined;
  private world: HTMLElement | undefined;
  private viewport: HTMLElement | undefined;
  private zoom = 1;
  private zoomGoal = 1;
  private held: HeldPoint | undefined;
  private heldLine: HeldLine | undefined;
  private carried: CarriedSheet | undefined;
  private widened: WidenedSheet | undefined;
  private cameFrom: PlaceToReturnTo | undefined;
  private landing: number | undefined;
  private isGliding = false;
  private isDragged = false;
  private mayTilt = false;
  private isZooming = false;
  private zoomAtStart = 1;
  private normalTimer: ReturnType<typeof setTimeout> | undefined;
  private frameRequest: number | undefined;
  private lastFrameAt = 0;

  constructor(options: StageOptions) {
    this.options = options;
  }

  get currentZoom(): number {
    return this.zoomGoal;
  }

  attach(viewport: HTMLElement, world: HTMLElement): () => void {
    this.viewport = viewport;
    this.world = world;
    world.style.setProperty("--notes-width", `${NOTES_WIDTH}px`);
    const observer = new ResizeObserver(() => this.windowResized());
    observer.observe(viewport);
    this.windowResized();
    return () => {
      observer.disconnect();
      this.world = undefined;
      this.viewport = undefined;
      if (this.frameRequest !== undefined) {
        cancelAnimationFrame(this.frameRequest);
        this.frameRequest = undefined;
      }
    };
  }

  attachSheet(uri: DocumentUri, element: HTMLElement): () => void {
    const rise = still(NEW_SHEET_RISE);
    this.standing.set(uri, { element, offset: still(), rise, lift: still() });
    return () => {
      if (this.standing.get(uri)?.element === element) {
        this.standing.delete(uri);
      }
    };
  }

  onFrame(listener: () => void): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  wake(): void {
    if (this.frameRequest === undefined && this.world) {
      this.lastFrameAt = performance.now();
      this.frameRequest = requestAnimationFrame((now) => this.runFrame(now));
    }
  }

  relayout(): void {
    this.followStrip();
    this.measureSheets();
    this.settle();
  }

  startAt(uri: DocumentUri | undefined, zoom: number): void {
    this.followStrip();
    this.zoomGoal = Math.max(this.smallestZoom(), Math.min(LARGEST_ZOOM, zoom));
    if (uri !== undefined) {
      this.holdSheet(uri, SIDE_ROOM);
      this.bringIn(uri);
    }
    this.landEverything();
    this.applyAll();
  }

  show(uri: DocumentUri): void {
    this.followStrip();
    this.mayTilt = false;
    if (this.zoomGoal < FAR_ZOOM) {
      this.cameFrom = undefined;
      this.zoomGoal = 1;
    }
    this.bringIn(uri);
  }

  showNotesOf(uri: DocumentUri): void {
    this.show(uri);
    const width = (this.sizes.get(uri)?.wholeGoal ?? 0) * this.zoomGoal;
    if (this.held && width > this.window.width - 2 * SIDE_ROOM) {
      this.held.goal = this.window.width - SIDE_ROOM - width;
      this.settle();
    }
  }

  showUpClose(uri: DocumentUri, clientX: number, clientY: number): void {
    const line = this.lineAt(clientX, clientY);
    this.show(uri);
    this.heldLine = line;
  }

  showAll(): void {
    const uri = this.anchorUri();
    this.followStrip();
    this.measureSheets();
    if (uri !== undefined) {
      this.holdSheet(uri);
      this.cameFrom = { uri, left: this.held?.at.value ?? SIDE_ROOM, zoom: this.zoomGoal };
      this.zoomGoal = this.zoomForAll();
      this.settle();
    }
  }

  showNormalSize(): void {
    const uri = this.anchorUri();
    const { cameFrom } = this;
    this.followStrip();
    this.cameFrom = undefined;
    this.heldLine = undefined;
    this.zoomGoal = 1;
    if (uri !== undefined && cameFrom?.uri === uri && cameFrom.zoom === 1) {
      this.holdSheet(uri, cameFrom.left);
      this.settle();
    } else if (uri !== undefined) {
      this.lineUpAround(uri);
    }
  }

  zoomBy(factor: number, clientX: number, clientY: number, isFine: boolean): void {
    this.followStrip();
    this.measureSheets();
    this.holdPoint(this.toStripX(clientX));
    this.cameFrom = undefined;
    const wanted = (isFine ? this.zoom : this.zoomGoal) * factor;
    this.heldLine = this.lineAt(clientX, clientY);
    this.zoomGoal = Math.max(this.smallestZoom(), Math.min(LARGEST_ZOOM, wanted));
    if (isFine) {
      this.startZooming();
      this.zoom = this.zoomGoal;
    }
    clearTimeout(this.normalTimer);
    this.normalTimer = setTimeout(() => this.catchNormalSize(), NORMAL_AFTER_MS);
    this.settle();
  }

  zoomStep(factor: number): void {
    const uri = this.anchorUri();
    const bounds = uri === undefined ? undefined : this.standing.get(uri)?.element;
    const { left = 0, right = this.window.width } = bounds?.getBoundingClientRect() ?? {};
    const area = this.viewport?.getBoundingClientRect();
    const shownLeft = Math.max(area?.left ?? 0, left);
    const shownRight = Math.min(area?.right ?? this.window.width, right);
    const middle = (area?.top ?? 0) + this.window.height / 2;
    this.zoomBy(factor, (shownLeft + shownRight) / 2, middle, false);
  }

  hold(): void {
    this.isDragged = true;
    this.stopMoving();
    this.bounce.speed = 0;
  }

  dragDesk(dx: number, dy: number, seconds: number): void {
    const { held } = this;
    if (!held) {
      return;
    }
    const { smallest, largest } = this.rests(this.placeNow());
    const moved = dx * (smallest > 0 || largest < 0 ? PULL_PAST_EDGE : 1);
    held.at.value += moved;
    held.at.speed = 0.65 * held.at.speed + 0.35 * (moved / Math.max(0.001, seconds));
    held.goal = held.at.value;
    this.bounce.value += dy * 0.12;
    this.applyAll();
  }

  letGo(isThrown: boolean): void {
    this.isDragged = false;
    const { held } = this;
    if (!held) {
      return;
    }
    const thrown = isThrown && !this.options.isCalm() ? held.at.speed : 0;
    const speed = Math.max(-FASTEST_THROW, Math.min(FASTEST_THROW, thrown));
    const run = speed / THROW_FRICTION;
    const strip = this.placeNow();
    const rest = restNear(strip, this.window.width, { from: run, direction: Math.sign(speed) });
    const isShort = Math.abs(run) < SHORTEST_THROW;
    this.landing = rest === undefined ? undefined : held.at.value + rest;
    held.at.speed = isShort ? 0 : rest === undefined ? speed : rest * THROW_FRICTION;
    this.isGliding = !isShort;
    if (isShort) {
      held.goal = this.landing ?? held.goal;
      this.settle();
    }
    this.wake();
  }

  scrollSideways(distance: number, atMs: number, isWheelStep: boolean): void {
    this.followStrip();
    this.stopMoving();
    this.wheel.turn(distance, atMs, isWheelStep);
  }

  liftSheet(uri: DocumentUri, clientX: number): void {
    const placed = this.placedSheet(uri);
    if (placed) {
      this.stopMoving();
      this.mayTilt = true;
      this.carried = { uri, grabbedAt: this.toStripX(clientX) - placed.left, pointerX: clientX };
      this.view.patch({ heldUri: uri });
      this.wake();
    }
  }

  carrySheet(clientX: number): void {
    if (this.carried) {
      this.carried.pointerX = clientX;
      this.placeCarriedSheet();
      this.applyAll();
      this.wake();
    }
  }

  dropSheet(): void {
    this.carried = undefined;
    this.view.patch({ heldUri: undefined });
    this.settle();
  }

  startWidening(uri: DocumentUri, clientX: number): void {
    const placed = this.placedSheet(uri);
    const sizes = this.sizes.get(uri);
    if (placed && sizes) {
      this.zoomGoal = this.zoom;
      this.holdSheet(uri);
      this.isDragged = true;
      const grabbedAt = this.toStripX(clientX) - placed.left - placed.width;
      this.widened = { uri, grabbedAt, pointerX: clientX, width: sizes.whole };
    }
  }

  widenTo(clientX: number): void {
    if (this.widened) {
      this.widened.pointerX = clientX;
      this.followWideningPointer();
      this.wake();
    }
  }

  stopWidening(): void {
    const { widened } = this;
    this.widened = undefined;
    this.isDragged = false;
    this.view.patch({ caught: undefined });
    if (widened) {
      const { strip } = this.options;
      strip.set(setWidth(strip.get(), widened.uri, widened.width));
      this.followStrip();
      this.moveToRest(0, SIDE_ROOM);
      this.settle();
    }
  }

  chooseWidth(uri: DocumentUri, width: SheetWidth | undefined): void {
    const { strip } = this.options;
    strip.set(setWidth(strip.get(), uri, width));
    this.followStrip();
    this.heldLine = undefined;
    this.lineUpAround(uri);
  }

  shownWidthOf(uri: DocumentUri): number {
    const placed = this.placedSheet(uri);
    return placed
      ? Math.min(this.window.width, placed.left + placed.width) - Math.max(0, placed.left)
      : 0;
  }

  shownPart(): { readonly from: number; readonly to: number } {
    const { left, right } = this.placeNow();
    const whole = right - left + 2 * SIDE_ROOM;
    const partAt = (x: number): number => Math.max(0, Math.min(1, (SIDE_ROOM - left + x) / whole));
    return { from: partAt(0), to: partAt(this.window.width) };
  }

  private windowResized(): void {
    if (!this.viewport) {
      return;
    }
    const before = this.placeAtRest();
    this.window = { width: this.viewport.clientWidth, height: this.viewport.clientHeight };
    const first = Math.max(
      0,
      before.sheets.findIndex((sheet) => sheet.left >= 0),
    );
    const uri = this.strip?.sheets[first]?.uri;
    this.followStrip();
    this.measureSheets();
    const index = this.indexOf(uri);
    if (uri !== undefined && index !== -1 && this.held && !this.carried && !this.widened) {
      this.holdSheet(uri, before.sheets[first]?.left);
      this.held.goal += shiftToShow(this.placeAtRest(), this.window.width, index);
      this.moveToRest(0, SIDE_ROOM);
    }
    this.settle();
  }

  private followStrip(): void {
    const strip = this.options.strip.get();
    if (strip !== this.strip) {
      const before = this.placeNow();
      const { strip: old } = this;
      this.strip = strip;
      this.measureSheets();
      this.holdOnAfterChange(old, before);
      this.slideFrom(old, before);
    }
  }

  private measureSheets(): void {
    const sheets = this.strip?.sheets ?? [];
    for (const sheet of sheets) {
      const content = this.options.contentOf(
        this.widened?.uri === sheet.uri ? { ...sheet, width: this.widened.width } : sheet,
      );
      const { whole, notes } = sizeOfSheet(content, this.window.width);
      const known = this.sizes.get(sheet.uri) ?? { whole, notes };
      this.sizes.set(sheet.uri, {
        whole: known.whole,
        notes: known.notes,
        wholeGoal: whole,
        notesGoal: notes,
        contentHeight: content.height,
        steadyHeight: this.sizes.get(sheet.uri)?.steadyHeight,
        isPicture: this.sizes.get(sheet.uri)?.isPicture ?? false,
      });
    }
    for (const uri of this.sizes.keys()) {
      if (!sheets.some((sheet) => sheet.uri === uri)) {
        this.sizes.delete(uri);
      }
    }
  }

  private holdOnAfterChange(old: StripState | undefined, before: PlacedStrip): void {
    const sheets = this.strip?.sheets ?? [];
    const { held } = this;
    if (this.carried && sheets[0]) {
      this.held = { uri: sheets[0].uri, part: 0, at: still(before.left), goal: before.left };
      return;
    }
    if (held && sheets.some((sheet) => sheet.uri === held.uri)) {
      return;
    }
    const gone = old?.sheets.findIndex((sheet) => sheet.uri === held?.uri) ?? -1;
    const next = sheets[Math.max(0, Math.min(gone, sheets.length - 1))];
    const left = before.sheets[gone]?.left ?? SIDE_ROOM;
    this.held = next && { uri: next.uri, part: 0, at: still(left), goal: left };
  }

  private slideFrom(old: StripState | undefined, before: PlacedStrip): void {
    const now = this.placeNow();
    for (const [index, sheet] of (old?.sheets ?? []).entries()) {
      const standing = this.standing.get(sheet.uri);
      const left = now.sheets[this.indexOf(sheet.uri)]?.left;
      const leftBefore = before.sheets[index]?.left;
      const isCarried = this.carried?.uri === sheet.uri;
      if (standing && left !== undefined && leftBefore !== undefined && !isCarried) {
        standing.offset.value += leftBefore - left;
      }
    }
  }

  private indexOf(uri: DocumentUri | undefined): number {
    return this.strip?.sheets.findIndex((sheet) => sheet.uri === uri) ?? -1;
  }

  private anchorUri(): DocumentUri | undefined {
    const { activeUri, sheets } = this.options.strip.get();
    return activeUri ?? sheets[0]?.uri;
  }

  private toStripX(clientX: number): number {
    return clientX - (this.viewport?.getBoundingClientRect().left ?? 0);
  }

  private place(widthOf: (sizes: SheetSizes) => number, left: number): PlacedStrip {
    const widths = (this.strip?.sheets ?? []).map((sheet) => {
      const sizes = this.sizes.get(sheet.uri);
      return sizes ? widthOf(sizes) : 0;
    });
    const index = Math.max(0, this.indexOf(this.held?.uri));
    const part = this.held?.part ?? 0;
    return placeStrip(widths, { index, left: left - part * (widths[index] ?? 0) });
  }

  private placeNow(): PlacedStrip {
    return this.place(({ whole }) => whole * this.zoom, this.held?.at.value ?? SIDE_ROOM);
  }

  private placeAtRest(): PlacedStrip {
    return this.place(({ wholeGoal }) => wholeGoal * this.zoomGoal, this.held?.goal ?? SIDE_ROOM);
  }

  private placedSheet(uri: DocumentUri): PlacedStrip["sheets"][number] | undefined {
    return this.placeNow().sheets[this.indexOf(uri)];
  }

  private rests(strip: PlacedStrip): { readonly smallest: number; readonly largest: number } {
    return whereStripRests(strip, this.window.width);
  }

  private zoomForAll(): number {
    return zoomShowingAll(
      [...this.sizes.values()].map(({ wholeGoal }) => wholeGoal),
      this.window.width,
    );
  }

  private smallestZoom(): number {
    return this.zoomForAll() * SMALLEST_OF_ALL;
  }

  private settle(): void {
    if (this.held) {
      this.held.goal += within(this.rests(this.placeAtRest()), 0);
    }
    this.wake();
  }

  private stopMoving(): void {
    this.isGliding = false;
    this.landing = undefined;
    if (this.held) {
      this.held.at.speed = 0;
    }
  }

  private holdSheet(uri: DocumentUri, goal?: number): void {
    const left = this.placedSheet(uri)?.left;
    if (left !== undefined) {
      this.stopMoving();
      this.held = { uri, part: 0, at: still(left), goal: goal ?? left };
    }
  }

  private holdPoint(x: number): void {
    const { sheets } = this.placeNow();
    const distanceTo = ({ left, width }: PlacedStrip["sheets"][number]): number =>
      Math.max(left - x, x - left - width, 0);
    const distances = sheets.map(distanceTo);
    const index = distances.indexOf(Math.min(...distances));
    const placed = sheets[index];
    const uri = this.strip?.sheets[index]?.uri;
    if (placed && uri !== undefined) {
      const part = Math.max(0, Math.min(1, (x - placed.left) / placed.width));
      const point = placed.left + part * placed.width;
      this.stopMoving();
      this.held = { uri, part, at: still(point), goal: point };
    }
  }

  private lineAt(clientX: number, clientY: number): HeldLine | undefined {
    const scroller = this.options.scrollerAt(clientX, clientY);
    if (!scroller) {
      return undefined;
    }
    const below = clientY - scroller.element.getBoundingClientRect().top;
    return { scroller, below, line: scroller.scrollTop() + below / this.zoom };
  }

  private bringIn(uri: DocumentUri): void {
    this.heldLine = undefined;
    this.holdSheet(uri);
    const index = this.indexOf(uri);
    if (this.held && index !== -1) {
      this.held.goal += shiftToShow(this.placeAtRest(), this.window.width, index);
      this.settle();
    }
  }

  private lineUpAround(uri: DocumentUri): void {
    this.holdSheet(uri);
    const index = this.indexOf(uri);
    if (this.held && index !== -1) {
      this.held.goal += restAround(this.placeAtRest(), this.window.width, index);
      this.settle();
    }
  }

  private panBy(distance: number, isFine: boolean): void {
    if (this.held) {
      const before = this.held.goal;
      this.held.goal -= distance;
      this.settle();
      if (isFine) {
        this.held.at.value += this.held.goal - before;
      }
    }
  }

  private moveToRest(direction: number, reach?: number): boolean {
    const shift = this.isDragged
      ? undefined
      : restNear(this.placeAtRest(), this.window.width, {
          direction,
          ...(reach === undefined ? {} : { reach }),
        });
    if (shift === undefined || !this.held) {
      return false;
    }
    this.held.goal += shift;
    this.settle();
    return true;
  }

  private catchNormalSize(): void {
    if (this.zoomGoal !== 1 && Math.abs(Math.log(this.zoomGoal)) < NEAR_NORMAL) {
      this.zoomGoal = 1;
      this.settle();
    }
  }

  private followWideningPointer(): void {
    const { widened, held } = this;
    if (!widened || !held) {
      return;
    }
    const wanted = this.toStripX(widened.pointerX) - widened.grabbedAt - held.at.value;
    const shares = Object.entries(widthsInWindow(this.window.width)) as [Share, number][];
    const caught = shares.find(([, width]) => Math.abs(width * this.zoom - wanted) < WIDTH_CATCH);
    widened.width = caught?.[0] ?? Math.max(1, Math.round(wanted / this.zoom));
    this.measureSheets();
    const sizes = this.sizes.get(widened.uri);
    if (sizes) {
      sizes.whole = sizes.wholeGoal;
      const left = held.at.value + sizes.whole * this.zoom;
      this.view.patch({ caught: caught && { width: caught[0], left } });
    }
  }

  private widenPastWindow(seconds: number): boolean {
    const { widened, held } = this;
    const isAtEdge =
      widened && this.window.width - this.toStripX(widened.pointerX) < WIDEN_EDGE && held;
    if (!isAtEdge) {
      return false;
    }
    held.at.value -= EDGE_SPEED * seconds;
    held.goal = held.at.value;
    this.followWideningPointer();
    return true;
  }

  private placeCarriedSheet(): void {
    const { carried } = this;
    const standing = carried && this.standing.get(carried.uri);
    const strip = this.placeNow();
    const index = this.indexOf(carried?.uri);
    const placed = strip.sheets[index];
    if (!carried || !standing || !placed) {
      return;
    }
    const left = this.toStripX(carried.pointerX) - carried.grabbedAt;
    const target = indexAtDrop(strip, index, left + placed.width / 2);
    if (target !== index) {
      this.options.strip.set(moveSheet(this.options.strip.get(), carried.uri, target));
      this.followStrip();
    }
    standing.offset.value = left - (this.placedSheet(carried.uri)?.left ?? left);
  }

  private carryTowardsEdge(seconds: number): void {
    const { carried, held } = this;
    if (!carried || !held) {
      return;
    }
    const x = this.toStripX(carried.pointerX);
    const direction = x < CARRY_EDGE ? 1 : this.window.width - x < CARRY_EDGE ? -1 : 0;
    if (direction !== 0) {
      const rests = this.rests(this.placeNow());
      held.at.value += within(rests, direction * EDGE_SPEED * seconds);
      held.goal = held.at.value;
    }
    this.placeCarriedSheet();
  }

  private runFrame(now: number): void {
    this.frameRequest = undefined;
    const seconds = frameSeconds(now - this.lastFrameAt);
    const isMoving = this.options.isCalm() ? this.landEverything() : this.moveEverything(seconds);
    this.applyAll();
    if (isMoving || this.carried) {
      this.lastFrameAt = now;
      this.frameRequest ??= requestAnimationFrame((next) => this.runFrame(next));
      return;
    }
    this.stopZooming();
    this.applyAll();
    this.options.onRested();
  }

  private landEverything(): boolean {
    this.stopMoving();
    this.zoom = this.zoomGoal;
    if (this.held && !this.isDragged) {
      this.held.at.value = this.held.goal;
    }
    for (const sizes of this.sizes.values()) {
      sizes.whole = sizes.wholeGoal;
      sizes.notes = sizes.notesGoal;
    }
    for (const { offset, rise, lift } of this.standing.values()) {
      [offset, rise, lift].forEach((moving) => Object.assign(moving, still()));
    }
    Object.assign(this.bounce, still());
    this.placeCarriedSheet();
    return false;
  }

  private moveEverything(seconds: number): boolean {
    const part = easedPart(seconds);
    this.carryTowardsEdge(seconds);
    const results = [
      this.widenPastWindow(seconds),
      this.moveZoom(part),
      this.hasPicturesToReplace(),
      this.moveStrip(part, seconds),
      !this.isDragged && springTowards(this.bounce, 0, SLIDING, seconds),
      ...[...this.sizes.values()].map((sizes) => this.moveSize(sizes, part)),
    ];
    for (const [uri, { offset, rise, lift }] of this.standing) {
      const isCarried = this.carried?.uri === uri;
      results.push(
        !isCarried && springTowards(offset, 0, SLIDING, seconds),
        springTowards(rise, 0, SETTLING, seconds),
        springTowards(lift, isCarried ? 100 : 0, SLIDING, seconds),
      );
    }
    return results.includes(true);
  }

  private moveZoom(part: number): boolean {
    if (this.zoom === this.zoomGoal) {
      return false;
    }
    this.startZooming();
    const goal = Math.log(this.zoomGoal);
    const eased = easeTowards(Math.log(this.zoom), goal, part, ZOOM_IS_THERE);
    this.zoom = eased === goal ? this.zoomGoal : Math.exp(eased);
    return true;
  }

  private moveStrip(part: number, seconds: number): boolean {
    const { held } = this;
    if (!held || this.isDragged) {
      return false;
    }
    if (this.isGliding) {
      const { smallest, largest } = this.rests(this.placeNow());
      const from = held.at.value;
      const limits = { smallest: from + smallest, largest: from + largest };
      const isGliding = glideWithin(held.at, limits, seconds);
      const lands = this.landing !== undefined && Math.abs(held.at.speed) < LANDING_SPEED;
      this.isGliding = isGliding && !lands;
      held.goal = lands && this.landing !== undefined ? this.landing : held.at.value;
      return true;
    }
    const isMoving = held.at.value !== held.goal;
    held.at.value = easeTowards(held.at.value, held.goal, part, 0.3);
    return isMoving;
  }

  private moveSize(sizes: SheetSizes, part: number): boolean {
    const isMoving = sizes.whole !== sizes.wholeGoal || sizes.notes !== sizes.notesGoal;
    sizes.whole = easeTowards(sizes.whole, sizes.wholeGoal, part, 0.3);
    sizes.notes = easeTowards(sizes.notes, sizes.notesGoal, part, 0.3);
    return isMoving;
  }

  private applyAll(): void {
    if (!this.world) {
      return;
    }
    const { sheets } = this.placeNow();
    this.keepHeightsSteady(sheets);
    this.world.toggleAttribute("data-lifted", this.zoom === 1 || this.isZooming);
    for (const [index, { uri }] of (this.strip?.sheets ?? []).entries()) {
      const standing = this.standing.get(uri);
      const sizes = this.sizes.get(uri);
      if (standing && sizes) {
        this.applySheet(standing, sizes, sheets[index]?.left ?? 0);
      }
    }
    this.scrollToHeldLine();
    this.showWhatChanged();
    for (const listener of this.frameListeners) {
      listener();
    }
  }

  private get isFarOrGoingFar(): boolean {
    return Math.min(this.zoom, this.zoomGoal) < FAR_ZOOM;
  }

  private keepHeightsSteady(sheets: PlacedStrip["sheets"]): void {
    if (!this.isZooming) {
      return;
    }
    const step = Math.floor(Math.log(Math.min(this.zoom, this.zoomGoal)) / Math.log(ZOOM_STEP));
    const zoom = ZOOM_STEP ** step;
    const middle = this.window.width / 2;
    if (this.isFarOrGoingFar) {
      this.showPictures();
    }
    const waiting = (this.strip?.sheets ?? [])
      .flatMap(({ uri }, index) => {
        const sizes = this.sizes.get(uri);
        const { left, width } = sheets[index] ?? { left: 0, width: 0 };
        return sizes ? [{ uri, sizes, fromMiddle: Math.abs(left + width / 2 - middle) }] : [];
      })
      .filter(
        ({ sizes }) =>
          sizes.isPicture !== this.isFarOrGoingFar ||
          this.heightAt(zoom, sizes) > (sizes.steadyHeight ?? 0),
      )
      .toSorted((one, other) => one.fromMiddle - other.fromMiddle);
    for (const { uri, sizes } of waiting.slice(0, SHEETS_REDRAWN_PER_FRAME)) {
      sizes.steadyHeight = this.heightAt(zoom, sizes);
      this.setPicture(uri, sizes, this.isFarOrGoingFar);
    }
  }

  private showPictures(): void {
    for (const [uri, sizes] of this.sizes) {
      this.setPicture(uri, sizes, true);
    }
  }

  private setPicture(uri: DocumentUri, sizes: SheetSizes, isPicture: boolean): void {
    if (sizes.isPicture !== isPicture) {
      sizes.isPicture = isPicture;
      this.options.showAsPicture(uri, isPicture);
    }
  }

  private hasPicturesToReplace(): boolean {
    return !this.isFarOrGoingFar && [...this.sizes.values()].some(({ isPicture }) => isPicture);
  }

  private heightAt(zoom: number, { contentHeight }: SheetSizes): number {
    return sheetHeight(this.window, zoom, contentHeight) / zoom;
  }

  private startZooming(): void {
    if (!this.isZooming) {
      this.isZooming = true;
      this.zoomAtStart = this.zoom;
      for (const sizes of this.sizes.values()) {
        sizes.steadyHeight = this.heightAt(this.zoom, sizes);
      }
    }
  }

  private stopZooming(): void {
    this.isZooming = false;
    for (const [uri, sizes] of this.sizes) {
      this.setPicture(uri, sizes, this.isFarOrGoingFar);
    }
    this.heldLine = undefined;
    for (const sizes of this.sizes.values()) {
      sizes.steadyHeight = undefined;
    }
  }

  private applySheet(standing: StandingSheet, sizes: SheetSizes, placedLeft: number): void {
    const { element, offset, rise, lift } = standing;
    const paper = sizes.whole - sizes.notes;
    const raised = lift.value / 100;
    const mayTilt = this.mayTilt && raised === 0;
    const wanted = mayTilt ? offset.speed * TILT_PER_SPEED : 0;
    const tilt = Math.max(-LARGEST_TILT_DEGREES, Math.min(LARGEST_TILT_DEGREES, wanted));
    const left = placedLeft + offset.value - (paper * (1 - this.zoom)) / 2;
    const top = ROOM_ABOVE + this.bounce.value + rise.value - raised * 10;
    const shownLeft = this.zoom === 1 ? Math.round(left) : left;
    const scale = this.zoom * (1 + raised * 0.012);
    const height = sizes.steadyHeight ?? this.heightAt(this.zoom, sizes);
    element.style.zIndex = lift.value > 1 ? "3" : "";
    element.style.width = `${paper}px`;
    element.style.height = `${height}px`;
    element.style.setProperty("--notes-now", `${sizes.notes}px`);
    this.keepHeaderReadable(element, paper, sizes.steadyHeight);
    element.style.transform = `translate(${shownLeft}px, ${Math.round(top)}px) rotate(${tilt}deg) scale(${scale})`;
  }

  private keepHeaderReadable(element: HTMLElement, paper: number, steady?: number): void {
    const top = element.querySelector<HTMLElement>("[data-sheet-top]");
    const header = top?.querySelector<HTMLElement>("header");
    const below = element.querySelector<HTMLElement>("[data-sheet-below]");
    if (!top || !header || !below) {
      return;
    }
    const height = HEADER_HEIGHT / this.zoom;
    const laidOut = steady === undefined ? height : HEADER_HEIGHT / this.zoomAtStart;
    top.style.height = `${laidOut}px`;
    below.style.minHeight = steady === undefined ? "" : `${steady}px`;
    below.style.transform = steady === undefined ? "" : `translateY(${height - laidOut}px)`;
    header.style.width = `${paper * this.zoom}px`;
    header.style.transform = `scale(${1 / this.zoom})`;
  }

  private scrollToHeldLine(): void {
    if (this.heldLine) {
      const { scroller, line, below } = this.heldLine;
      scroller.scrollTo(Math.max(0, line - below / this.zoom));
    }
  }

  private showWhatChanged(): void {
    const { isFar, showsAll, isNormalSize } = this.view.get();
    const next = {
      isFar: this.zoom < FAR_ZOOM,
      showsAll: this.zoomGoal <= this.zoomForAll() * ALMOST_ALL,
      isNormalSize: this.zoomGoal === 1,
    };
    const hasChanged =
      next.isFar !== isFar || next.showsAll !== showsAll || next.isNormalSize !== isNormalSize;
    if (hasChanged) {
      this.view.patch(next);
    }
  }
}
