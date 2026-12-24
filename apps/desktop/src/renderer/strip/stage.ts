import type { Point, SheetWidth } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Store } from "../shared/store.ts";
import { dropZones } from "./drop-zones.ts";
import {
  HAND_RATE,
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
import { SheetInHand, type HandPoint } from "./sheet-in-hand.ts";
import { Lens, pinchedZoom, steppedZoom } from "./lens.ts";
import { nextPaint } from "../shared/next-paint.ts";
import { SidewaysWheel } from "./sideways-wheel.ts";
import { StandingSheet, type LaidOutAt, type Stance } from "./standing-sheet.ts";
import {
  HEADER_HEIGHT,
  OVERVIEW_GAP,
  OVERVIEW_SIDE_ROOM,
  OVERVIEW_ROOM_ABOVE,
  PAIR_GAP,
  ROOM_ABOVE,
  SHEET_GAP,
  SIDE_ROOM,
  SLIT,
  catchingWidths,
  fullWidth,
  heightInNormal,
  heightInOverview,
  layOut,
  overviewRoom,
  overviewZoom,
  shareWithin,
  sizeAlone,
  sizesOfPair,
  widthOfPlace,
  withNotes,
  type CatchingWidth,
  type LaidOut,
  type MeasuredPlace,
  type SheetContent,
  type SheetSize,
  type Size,
  type Spot,
} from "./strip-layout.ts";
import {
  indexOfPlace,
  placesOf,
  sheetAt,
  type DropTarget,
  type Place,
  type Sheet,
  type StripState,
} from "./strip-model.ts";
import {
  placeStrip,
  REACH_BEHIND,
  restNear,
  shiftToShow,
  whereStripRests,
  within,
  type PlacedStrip,
  type StripRests,
} from "./strip-rest.ts";

const NEW_SHEET_RISE = 16;
const HAND_SCALE = 0.55;
const HAND_HOLDS_AT = 24;
const SMALLEST_IN_HAND = 90;
const LARGEST_IN_HAND = 240;
const CARRY_EDGE = 40;
const CARRY_SPEED = 500;
const SLIDES_AFTER_SECONDS = 0.5;
const FULL_SPEED_PAST = 24;
const WIDEN_SPEED = 700;
const WIDTH_CATCH = 9;
const WIDTH_STEP = 24;
const SHARE_STEP = 0.02;
const CATCHING_SHARES = [1 / 3, 1 / 2, 2 / 3];
const PULL_PAST_EDGE = 0.35;
const FASTEST_THROW = 5_000;
const SHORTEST_THROW = 40;
const LANDING_SPEED = 60;
const NEAR_ENOUGH_TO_TYPE = 0.5;
const SHEETS_REDRAWN_PER_FRAME = 2;
const FRAME_ROOM = 9;
const SLIT_WIDTH = 10;

export interface CaughtWidth {
  readonly name: CatchingWidth | undefined;
  readonly left: number;
}

export interface StageView {
  readonly isOverview: boolean;
  readonly closeUp: { readonly uri: DocumentUri; readonly zoom: number } | undefined;
  readonly heldUri: DocumentUri | undefined;
  readonly isHeldNew: boolean;
  readonly dropping: DropTarget["kind"] | undefined;
  readonly caught: CaughtWidth | undefined;
}

export interface Scroller {
  readonly element: HTMLElement;
  readonly scrollTop: () => number;
  readonly scrollTo: (top: number) => void;
}

export type NewSize = { readonly width: SheetWidth | undefined } | { readonly share: number };

export interface StageOptions {
  readonly strip: Store<StripState>;
  readonly contentOf: (sheet: Sheet) => SheetContent;
  readonly scrollerAt: (clientX: number, clientY: number) => Scroller | undefined;
  readonly showAsPicture: (uri: DocumentUri, isPicture: boolean) => void;
  readonly isCalm: () => boolean;
  readonly pageAt: (uri: DocumentUri) => HTMLElement | undefined;
  readonly onPageMoved: () => void;
  readonly renderNow: (change: () => void) => void;
  readonly onDropped: (uri: DocumentUri, target: DropTarget) => void;
  readonly onResized: (uri: DocumentUri, size: NewSize) => void;
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface HeldLine {
  readonly scroller: Scroller;
  readonly uri: DocumentUri;
  readonly line: number;
  readonly below: number;
  readonly sheetTop: number;
}

interface WidenedSheet {
  readonly uri: DocumentUri;
  readonly isPair: boolean;
  readonly grabbedAt: number;
  readonly slidesWithin: number;
  secondsAtEdge: number;
  pointerX: number;
  size: NewSize | undefined;
}

interface CloseUp {
  readonly uri: DocumentUri;
  readonly left: number;
  readonly sheets: readonly Sheet[];
  readonly windowWidth: number;
}

interface ShownOverview {
  readonly layout: LaidOut;
  readonly mark: Spot | undefined;
  readonly joined: { readonly uri: DocumentUri; readonly size: SheetSize } | undefined;
}

function isSameArrangement(one: readonly Sheet[], other: readonly Sheet[]): boolean {
  return (
    one.length === other.length &&
    one.every(({ uri, shareWithNext }, index) => {
      const sheet = other[index];
      return uri === sheet?.uri && shareWithNext === sheet.shareWithNext;
    })
  );
}

export class Stage {
  readonly view = new Store<StageView>({
    isOverview: false,
    closeUp: undefined,
    heldUri: undefined,
    isHeldNew: false,
    dropping: undefined,
    caught: undefined,
  });
  private readonly options: StageOptions;
  private readonly standing = new Map<DocumentUri, StandingSheet>();
  private readonly contentHeights = new Map<DocumentUri, number>();
  private readonly frameListeners = new Set<() => void>();
  private readonly bounce = still();
  private readonly left: Moving = still(SIDE_ROOM);
  private readonly wheel = new SidewaysWheel({
    move: (distance, isFine) => this.panBy(distance, isFine),
    catchRest: (direction, reach) => this.moveToRest(direction, reach),
  });
  private window: Size = { width: 1_200, height: 800 };
  private strip: StripState = { sheets: [], activeUri: undefined };
  private places: readonly Place[] = [];
  private measured: readonly MeasuredPlace[] = [];
  private world: HTMLElement | undefined;
  private viewport: HTMLElement | undefined;
  private zoom = 0.3;
  private normalLeft = SIDE_ROOM;
  private overviewLeft = OVERVIEW_SIDE_ROOM;
  private cameFrom: { readonly left: number; readonly sheets: readonly Sheet[] } | undefined;
  private closeUp: CloseUp | undefined;
  private inFront: { readonly uri: DocumentUri; readonly lens: Lens } | undefined;
  private hand: SheetInHand | undefined;
  private arriving: { readonly uri: DocumentUri; readonly stance: Stance } | undefined;
  private widened: WidenedSheet | undefined;
  private heldLine: HeldLine | undefined;
  private landing: number | undefined;
  private isGliding = false;
  private isDragged = false;
  private isDropping = false;
  private isBetweenViews = false;
  private frameRequest: number | undefined;
  private lastFrameAt = 0;

  constructor(options: StageOptions) {
    this.options = options;
  }

  get isOverview(): boolean {
    return this.view.get().isOverview;
  }

  attach(viewport: HTMLElement, world: HTMLElement): () => void {
    this.viewport = viewport;
    this.world = world;
    const observer = new ResizeObserver(() => {
      const { width, height } = this.window;
      if (width !== viewport.clientWidth || height !== viewport.clientHeight) {
        this.windowResized();
      }
    });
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
    const standing = new StandingSheet(element);
    this.standing.set(uri, standing);
    return () => {
      if (this.standing.get(uri) === standing) {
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

  async whenStill(): Promise<void> {
    do {
      await nextPaint();
    } while (this.frameRequest !== undefined);
  }

  wake(): void {
    if (this.frameRequest === undefined && this.world) {
      this.lastFrameAt = performance.now();
      this.frameRequest = requestAnimationFrame((now) => this.runFrame(now));
    }
  }

  relayout(): void {
    this.followStrip();
    this.measure();
    this.settle();
  }

  startAt(uri: DocumentUri | undefined): void {
    this.followStrip();
    if (uri !== undefined) {
      this.lookAt(uri, SIDE_ROOM);
    }
    this.moveEverything(0, 1);
    this.drawEverything(true);
  }

  show(uri: DocumentUri): void {
    this.followStrip();
    if (this.closeUp?.uri !== uri) {
      this.leaveCloseUp();
    }
    const index = indexOfPlace(this.places, uri);
    const spot = this.layoutInNormal().places[index];
    if (!spot) {
      return;
    }
    const at = this.isOverview ? this.leftOfPlaceNow(index) : this.normalLeft + spot.left;
    this.stopMoving();
    this.heldLine = undefined;
    this.cameFrom = undefined;
    this.switchTo(false);
    this.lookAt(uri, at);
    this.wake();
  }

  showNotesOf(uri: DocumentUri): void {
    this.show(uri);
    const spot = this.layoutInNormal().places[indexOfPlace(this.places, uri)];
    if (spot && spot.width > fullWidth(this.window.width)) {
      this.normalLeft = this.window.width - SIDE_ROOM - spot.width - spot.left;
      this.settle();
    }
  }

  showUpClose(uri: DocumentUri, clientX: number, clientY: number): void {
    const scroller = this.options.scrollerAt(clientX, clientY);
    const now = this.standing.get(uri)?.now;
    const line = scroller &&
      now && {
        scroller,
        uri,
        below: clientY - scroller.element.getBoundingClientRect().top,
        sheetTop: now.top,
      };
    this.show(uri);
    this.heldLine = line &&
      now && { ...line, line: line.scroller.scrollTop() + line.below / now.zoom };
  }

  showCloseUp(uri: DocumentUri): void {
    this.putBack();
    this.stopWidening(true);
    this.show(uri);
    if (this.closeUp || !sheetAt(this.strip, uri)) {
      return;
    }
    this.closeUp = {
      uri,
      left: this.normalLeft,
      sheets: this.strip.sheets,
      windowWidth: this.window.width,
    };
    this.putInFront({ uri, lens: new Lens() });
    this.changeRoom(() => this.view.patch({ closeUp: { uri, zoom: 1 } }));
    this.wake();
  }

  leaveCloseUp(): boolean {
    const { closeUp } = this;
    if (!closeUp) {
      return false;
    }
    this.closeUp = undefined;
    this.inFront?.lens.putAway();
    this.changeRoom(() => this.view.patch({ closeUp: undefined }));
    this.normalLeft = closeUp.left;
    const isSameRoom = closeUp.windowWidth === this.window.width;
    if (!isSameRoom || !isSameArrangement(closeUp.sheets, this.strip.sheets)) {
      this.lookAt(closeUp.uri, closeUp.left);
    }
    this.settle();
    return true;
  }

  pinchCloseUp(pixels: number, clientX: number, clientY: number): void {
    this.changeLens((lens, page) => {
      const corner = lens.cornerOf(page);
      const at = { x: clientX - corner.x, y: clientY - corner.y };
      lens.zoomTo(pinchedZoom(lens.zoom, pixels), at, roomOf(page));
    });
  }

  stepCloseUp(direction: 1 | -1): void {
    this.changeLens((lens, page) => {
      lens.zoomTo(steppedZoom(lens.zoom, direction), middleOf(page), roomOf(page));
    });
  }

  zoomCloseUpTo(zoom: number, middle: Point = { x: 0.5, y: 0.5 }): void {
    this.changeLens((lens, page) => {
      const room = roomOf(page);
      lens.zoomTo(zoom, middleOf(page), room);
      lens.lookAt(middle, room);
    });
  }

  moveCloseUp(across: number, down: number): Point {
    let left: Point = { x: across, y: down };
    this.changeLens((lens, page) => {
      left = lens.moveBy(across, down, roomOf(page));
    });
    return left;
  }

  showOverview(): void {
    this.leaveCloseUp();
    if (!this.isOverview && !this.widened) {
      this.followStrip();
      this.measure();
      this.stopMoving();
      this.heldLine = undefined;
      this.cameFrom = { left: this.normalLeft, sheets: this.strip.sheets };
      this.switchTo(true);
      this.fitOverview();
      this.wake();
    }
  }

  leaveOverview(): void {
    if (!this.isOverview) {
      return;
    }
    const { cameFrom } = this;
    const { activeUri, sheets } = this.options.strip.get();
    if (cameFrom && isSameArrangement(cameFrom.sheets, sheets)) {
      this.stopMoving();
      this.cameFrom = undefined;
      this.switchTo(false);
      this.normalLeft = cameFrom.left;
      this.settle();
      return;
    }
    const uri = activeUri ?? sheets[0]?.uri;
    if (uri === undefined) {
      this.switchTo(false);
      this.wake();
    } else {
      this.show(uri);
    }
  }

  grabDesk(): void {
    this.stopMoving();
    this.isDragged = true;
    this.setLeftGoal(this.left.value);
    this.bounce.speed = 0;
  }

  dragDesk(dx: number, dy: number, seconds: number): void {
    if (this.isOverview) {
      this.moveOverviewTo(this.overviewLeft + dx);
      this.left.value = this.overviewLeft;
    } else {
      const { smallest, largest } = this.restsFrom(this.left.value);
      const moved = dx * (smallest > 0 || largest < 0 ? PULL_PAST_EDGE : 1);
      this.left.value += moved;
      this.left.speed = 0.65 * this.left.speed + 0.35 * (moved / Math.max(0.001, seconds));
      this.normalLeft = this.left.value;
    }
    this.bounce.value += dy * 0.12;
    this.drawEverything();
  }

  releaseDesk(isThrown: boolean): void {
    this.isDragged = false;
    if (this.isOverview) {
      this.left.speed = 0;
      this.wake();
      return;
    }
    const thrown = isThrown && !this.options.isCalm() ? this.left.speed : 0;
    const speed = Math.max(-FASTEST_THROW, Math.min(FASTEST_THROW, thrown));
    const run = speed / THROW_FRICTION;
    const rest = restNear(this.placedFrom(this.left.value), this.window.width, {
      from: run,
      direction: Math.sign(speed),
    });
    const isShort = Math.abs(run) < SHORTEST_THROW;
    this.landing = rest === undefined ? undefined : this.left.value + rest;
    this.left.speed = isShort ? 0 : rest === undefined ? speed : rest * THROW_FRICTION;
    this.isGliding = !isShort;
    if (isShort) {
      this.normalLeft = this.landing ?? this.normalLeft;
      this.settle();
    }
    this.wake();
  }

  scrollSideways(distance: number, atMs: number, isWheelStep: boolean): void {
    if (!this.hand && !this.widened && !this.closeUp) {
      this.followStrip();
      this.stopMoving();
      this.wheel.turn(distance, atMs, isWheelStep);
    }
  }

  pickUp(
    uri: DocumentUri,
    point: HandPoint,
    grabbedAt: { readonly x: number; readonly y: number },
  ): void {
    const wasInOverview = this.isOverview;
    this.showOverview();
    this.stopMoving();
    const layout = this.layoutInOverview();
    const spot = layout.sheets.get(uri);
    if (!wasInOverview && spot) {
      this.moveOverviewTo(point.x - grabbedAt.x * spot.width - spot.left);
    }
    this.hand = new SheetInHand({
      uri,
      point,
      grabbedAt,
      wasInOverview,
      isNew: spot === undefined,
      zones: dropZones(this.places, layout.places, uri),
      onTarget: () => this.wake(),
    });
    this.hand.aim(this.overviewLeft);
    this.view.patch({ heldUri: uri, isHeldNew: spot === undefined });
    this.wake();
  }

  aim(point: HandPoint): void {
    if (this.hand) {
      this.hand.moveTo(point, this.overviewLeft);
      this.wake();
    }
  }

  drop(): void {
    const { hand } = this;
    if (!hand) {
      return;
    }
    const { wanted, uri, wasInOverview, isNew } = hand;
    const before = this.strip.sheets;
    const mark = this.shownOverview().mark;
    this.arriving = isNew
      ? { uri, stance: this.stanceInHand(hand, this.sizeInHand(uri)) }
      : undefined;
    this.emptyHand();
    if (wanted && wanted.kind !== "home") {
      this.isDropping = true;
      this.options.onDropped(uri, wanted);
      this.followStrip();
      this.isDropping = false;
    }
    const hasChanged = !isSameArrangement(before, this.strip.sheets);
    const isOnStrip = sheetAt(this.strip, uri) !== undefined;
    if (!wasInOverview) {
      if (hasChanged && isOnStrip) {
        this.show(uri);
      } else {
        this.leaveOverview();
      }
    } else if (hasChanged && this.isOverview) {
      const width = this.layoutInOverview().sheets.get(uri)?.width ?? 0;
      const seen =
        wanted?.kind === "beside" && mark
          ? this.overviewLeft + mark.left
          : hand.point.x - width / 2;
      this.settleOverviewAfterDrop(uri, seen, isNew);
    }
    this.wake();
  }

  putBack(): boolean {
    const { hand } = this;
    if (!hand) {
      return false;
    }
    this.emptyHand();
    if (!hand.wasInOverview) {
      this.leaveOverview();
    }
    this.wake();
    return true;
  }

  startWidening(uri: DocumentUri, clientX: number): void {
    const index = indexOfPlace(this.places, uri);
    const spot = this.layoutInNormal().sheets.get(uri);
    if (this.isOverview || !spot) {
      return;
    }
    this.stopMoving();
    this.normalLeft = this.left.value;
    const edge = this.normalLeft + spot.left + spot.width;
    this.widened = {
      uri,
      isPair: this.places[index]?.length === 2,
      grabbedAt: this.toStripX(clientX) - edge,
      slidesWithin: Math.min(SIDE_ROOM, this.window.width - this.toStripX(clientX)),
      secondsAtEdge: 0,
      pointerX: clientX,
      size: undefined,
    };
  }

  widenTo(clientX: number): void {
    if (this.widened) {
      this.widened.pointerX = clientX;
      this.followWideningPointer();
      this.wake();
    }
  }

  stopWidening(isCancelled = false): boolean {
    const { widened } = this;
    this.widened = undefined;
    this.view.patch({ caught: undefined });
    if (widened?.size && !isCancelled) {
      this.options.onResized(widened.uri, widened.size);
    }
    this.relayout();
    return widened !== undefined;
  }

  nudgeWidth(uri: DocumentUri, direction: number): void {
    const place = this.places[indexOfPlace(this.places, uri)];
    const width = this.layoutInNormal().sheets.get(uri)?.width;
    if (!place || width === undefined || this.isOverview) {
      return;
    }
    const share = (place[0].shareWithNext ?? 0.5) + direction * SHARE_STEP;
    this.options.onResized(
      uri,
      place.length === 2
        ? { share: shareWithin(share, this.window.width) }
        : { width: width + direction * WIDTH_STEP },
    );
    this.relayout();
  }

  shownWidthOf(uri: DocumentUri): number {
    const now = this.standing.get(uri)?.now;
    if (!now) {
      return 0;
    }
    const left = this.left.value + now.left;
    return Math.min(this.window.width, left + now.whole * now.zoom) - Math.max(0, left);
  }

  shownPart(): { readonly from: number; readonly to: number } {
    if (this.isOverview) {
      return { from: 0, to: 1 };
    }
    const whole = this.layoutInNormal().width + 2 * SIDE_ROOM;
    const partAt = (x: number): number =>
      Math.max(0, Math.min(1, (SIDE_ROOM - this.left.value + x) / whole));
    return { from: partAt(0), to: partAt(this.window.width) };
  }

  handPoint(): HandPoint | undefined {
    return this.hand?.point;
  }

  dropMarks(): { readonly home: Box | undefined; readonly mark: Box | undefined } {
    if (!this.hand) {
      return { home: undefined, mark: undefined };
    }
    const { layout, mark } = this.shownOverview();
    const home = layout.sheets.get(this.hand.uri);
    const room = this.window.height - 2 * OVERVIEW_ROOM_ABOVE;
    const height = this.laidOutInOverview(this.hand.uri).height * this.zoom;
    return {
      home: home && this.toBox(home, height),
      mark: mark && this.toBox(mark, room),
    };
  }

  pairFrames(): readonly Box[] {
    const { mark } = this.dropMarks();
    const joinedUri = mark && this.shownOverview().joined?.uri;
    return this.places.flatMap((place) => {
      const isJoined = place.some(({ uri }) => uri === joinedUri);
      if (place.length === 1 && !isJoined) {
        return [];
      }
      const boxes = place.flatMap(({ uri }) => this.boxNow(uri) ?? []);
      return [around(isJoined && mark ? [...boxes, mark] : boxes)];
    });
  }

  private boxNow(uri: DocumentUri): Box | undefined {
    if (this.hand?.uri === uri) {
      return this.dropMarks().home;
    }
    const { now, laidOut } = this.standing.get(uri) ?? {};
    return (
      now &&
      laidOut && {
        left: this.left.value + now.left,
        top: now.top,
        width: now.whole * now.zoom,
        height: laidOut.height * now.zoom,
      }
    );
  }

  private toBox(spot: Spot, height: number): Box {
    return {
      left: this.left.value + spot.left,
      top: OVERVIEW_ROOM_ABOVE,
      width: spot.width,
      height,
    };
  }

  private windowResized(): void {
    if (!this.viewport) {
      return;
    }
    this.putBack();
    if (this.closeUp) {
      this.measureRoom();
      this.wake();
      return;
    }
    const before = this.placedFrom(this.normalLeft);
    this.window = { width: this.viewport.clientWidth, height: this.viewport.clientHeight };
    const first = Math.max(
      0,
      before.places.findIndex((place) => place.left >= 0),
    );
    this.followStrip();
    this.measure();
    const left = this.places[first]?.length === 2 ? SIDE_ROOM : before.places[first]?.left;
    if (left !== undefined && !this.widened) {
      this.lookAtPlace(first, left);
      this.moveToRest(0, REACH_BEHIND);
    }
    this.cameFrom = undefined;
    if (this.isOverview) {
      this.fitOverview();
    }
    this.settle();
  }

  private measureRoom(): void {
    if (this.viewport) {
      this.window = { width: this.viewport.clientWidth, height: this.viewport.clientHeight };
      this.measure();
    }
  }

  private changeRoom(change: () => void): void {
    const leftOf = (): number => this.viewport?.getBoundingClientRect().left ?? 0;
    const before = leftOf();
    this.stopMoving();
    this.options.renderNow(change);
    this.left.value += before - leftOf();
    this.measureRoom();
  }

  private changeLens(change: (lens: Lens, page: HTMLElement) => void): void {
    const { closeUp, inFront } = this;
    const page = closeUp && this.options.pageAt(closeUp.uri);
    if (!closeUp || !inFront || !page) {
      return;
    }
    change(inFront.lens, page);
    const { zoom } = inFront.lens;
    if (zoom !== this.view.get().closeUp?.zoom) {
      this.view.patch({ closeUp: { uri: closeUp.uri, zoom } });
    }
    this.wake();
  }

  private putInFront(next: { readonly uri: DocumentUri; readonly lens: Lens } | undefined): void {
    const { inFront } = this;
    if (inFront) {
      this.standing.get(inFront.uri)?.element.removeAttribute("data-in-front");
      const page = this.options.pageAt(inFront.uri);
      if (page) {
        new Lens().draw(page);
      }
    }
    this.inFront = next;
    if (next) {
      this.standing.get(next.uri)?.element.setAttribute("data-in-front", "");
    }
  }

  private followStrip(): void {
    const strip = this.options.strip.get();
    if (strip === this.strip) {
      return;
    }
    const before = this.strip;
    const layout = this.layoutInNormal();
    this.strip = strip;
    this.measure();
    if (this.closeUp && !sheetAt(strip, this.closeUp.uri)) {
      this.leaveCloseUp();
    }
    if (isSameArrangement(before.sheets, strip.sheets)) {
      return;
    }
    this.putBack();
    this.stayWhere(before, layout);
    if (this.isOverview && !this.isDropping) {
      this.fitOverview();
    }
  }

  private stayWhere(before: StripState, layout: LaidOut): void {
    const isShown = ({ uri }: Sheet): boolean => {
      const { left, width } = layout.sheets.get(uri) ?? { left: 0, width: 0 };
      const from = this.normalLeft + left;
      return from < this.window.width && from + width > 0;
    };
    const shown = before.sheets.filter((sheet) => isShown(sheet) && sheetAt(this.strip, sheet.uri));
    const anchor = shown.find(({ uri }) => uri === this.strip.activeUri) ?? shown[0];
    if (anchor) {
      const now = this.layoutInNormal().sheets.get(anchor.uri)?.left ?? 0;
      this.normalLeft += (layout.sheets.get(anchor.uri)?.left ?? now) - now;
    }
  }

  private measure(): void {
    this.places = placesOf(this.strip.sheets);
    const { width } = this.window;
    const { uri: widenedUri, size } = this.widened ?? {};
    this.contentHeights.clear();
    this.measured = this.places.map((place): MeasuredPlace => {
      const [left, right] = place;
      const isWidened = size !== undefined && left.uri === widenedUri;
      const own = isWidened && "width" in size ? { ...left, width: size.width } : left;
      const first = this.readContent(own);
      if (!right) {
        return [{ uri: left.uri, size: sizeAlone(first, width) }];
      }
      const share = isWidened && "share" in size ? size.share : (left.shareWithNext ?? 0.5);
      const sizes = sizesOfPair(share, [first, this.readContent(right)], width);
      return [
        { uri: left.uri, size: sizes[0] },
        { uri: right.uri, size: sizes[1] },
      ];
    });
  }

  private readContent(sheet: Sheet): SheetContent {
    const content = this.options.contentOf(sheet);
    this.contentHeights.set(sheet.uri, content.height);
    return content;
  }

  private sizeOf(uri: DocumentUri): SheetSize | undefined {
    return this.measured.flat().find((measured) => measured.uri === uri)?.size;
  }

  private layoutInNormal(): LaidOut {
    return layOut(this.measured, { zoom: 1, gap: SHEET_GAP });
  }

  private layoutInOverview(): LaidOut {
    return layOut(this.measured, { zoom: this.zoom, gap: OVERVIEW_GAP });
  }

  private shownOverview(): ShownOverview {
    const layout = this.layoutInOverview();
    const target = this.hand?.target;
    if (target?.kind === "between") {
      return { ...this.withSlit(layout, target.index), joined: undefined };
    }
    const index = target?.kind === "beside" ? indexOfPlace(this.places, target.uri) : -1;
    const spot = layout.places[index];
    return target?.kind === "beside" && spot
      ? this.withHole(layout, target, spot, this.places[index]?.[0])
      : { layout, mark: undefined, joined: undefined };
  }

  private withHole(
    layout: LaidOut,
    target: Extract<DropTarget, { readonly kind: "beside" }>,
    spot: Spot,
    left: Sheet | undefined,
  ): ShownOverview {
    const share = left?.shareWithNext ?? 0.5;
    const mateShare = left?.uri === target.uri ? share : 1 - share;
    const gap = PAIR_GAP * this.zoom;
    const mateWidth = (spot.width - gap) * mateShare;
    const holeWidth = spot.width - gap - mateWidth;
    const isHoleFirst = target.side === "left";
    const mateLeft = spot.left + (isHoleFirst ? holeWidth + gap : 0);
    const holeLeft = spot.left + (isHoleFirst ? 0 : mateWidth + gap);
    const hasNotes = (this.sizeOf(target.uri)?.notes ?? 0) > 0;
    const sheets = new Map(layout.sheets).set(target.uri, { left: mateLeft, width: mateWidth });
    return {
      layout: { ...layout, sheets },
      mark: { left: holeLeft, width: holeWidth },
      joined: { uri: target.uri, size: withNotes(mateWidth / this.zoom, hasNotes) },
    };
  }

  private withSlit(
    layout: LaidOut,
    index: number,
  ): { readonly layout: LaidOut; readonly mark: Spot } {
    const shift = (place: number): number => (place < index ? -SLIT / 2 : SLIT / 2);
    const places = layout.places.map((spot, at) => ({ ...spot, left: spot.left + shift(at) }));
    const sheets = new Map(
      this.places.flatMap((place, at) =>
        place.flatMap(({ uri }) => {
          const spot = layout.sheets.get(uri);
          return spot ? [[uri, { ...spot, left: spot.left + shift(at) }] as const] : [];
        }),
      ),
    );
    const next = places[index];
    const previous = places[index - 1];
    const half = (SLIT + OVERVIEW_GAP) / 2;
    const middle = next
      ? next.left - half
      : previous
        ? previous.left + previous.width + half
        : this.window.width / 2 - this.overviewLeft;
    return {
      layout: { ...layout, places, sheets },
      mark: { left: middle - SLIT_WIDTH / 2, width: SLIT_WIDTH },
    };
  }

  private placedFrom(left: number): PlacedStrip {
    return placeStrip(this.measured.map(widthOfPlace), { index: 0, left });
  }

  private restsFrom(left: number): StripRests {
    return whereStripRests(this.placedFrom(left), this.window.width);
  }

  private lookAt(uri: DocumentUri, left: number): void {
    this.lookAtPlace(indexOfPlace(this.places, uri), left);
  }

  private lookAtPlace(index: number, left: number): void {
    if (index !== -1) {
      const strip = placeStrip(this.measured.map(widthOfPlace), { index, left });
      this.normalLeft = strip.left + shiftToShow(strip, this.window.width, index);
    }
  }

  private leftOfPlaceNow(index: number): number {
    const lefts = (this.places[index] ?? []).flatMap(
      ({ uri }) => this.standing.get(uri)?.now?.left ?? [],
    );
    return lefts.length > 0 ? this.left.value + Math.min(...lefts) : this.window.width;
  }

  private settle(): void {
    this.normalLeft += within(this.restsFrom(this.normalLeft), 0);
    this.moveOverviewTo(this.overviewLeft);
    this.wake();
  }

  private stopMoving(): void {
    this.isGliding = false;
    this.landing = undefined;
    this.left.speed = 0;
  }

  private setLeftGoal(left: number): void {
    if (this.isOverview) {
      this.overviewLeft = left;
    } else {
      this.normalLeft = left;
    }
  }

  private switchTo(isOverview: boolean): void {
    if (this.isOverview !== isOverview) {
      this.isBetweenViews = true;
      this.view.patch({ isOverview });
    }
  }

  private fitOverview(): void {
    this.zoom = overviewZoom(this.measured, this.window.width);
    const { width, sheets } = this.layoutInOverview();
    const active =
      this.strip.activeUri === undefined ? undefined : sheets.get(this.strip.activeUri);
    const isTooWide = width > overviewRoom(this.window.width);
    const middle = isTooWide && active ? active.left + active.width / 2 : width / 2;
    this.moveOverviewTo(this.window.width / 2 - middle);
  }

  private moveOverviewTo(left: number): void {
    const atStart = OVERVIEW_SIDE_ROOM;
    const atEnd = this.window.width - OVERVIEW_SIDE_ROOM - this.layoutInOverview().width;
    const smallest = Math.min(atStart, atEnd);
    this.overviewLeft = Math.max(smallest, Math.min(Math.max(atStart, atEnd), left));
  }

  private settleOverviewAfterDrop(uri: DocumentUri, seenAt: number, isNew: boolean): void {
    const room = overviewRoom(this.window.width);
    const isOnStrip = sheetAt(this.strip, uri) !== undefined;
    if (isNew || !isOnStrip || this.layoutInOverview().width > room) {
      this.fitOverview();
    }
    const spot = this.layoutInOverview().sheets.get(uri);
    if (spot) {
      const start = OVERVIEW_SIDE_ROOM;
      const furthest = Math.max(start, this.window.width - start - spot.width);
      this.moveOverviewTo(Math.max(start, Math.min(furthest, seenAt)) - spot.left);
    }
  }

  private emptyHand(): void {
    this.hand?.letGo();
    this.hand = undefined;
    this.view.patch({ heldUri: undefined, isHeldNew: false, dropping: undefined });
  }

  private panBy(distance: number, isFine: boolean): void {
    const goal = (): number => (this.isOverview ? this.overviewLeft : this.normalLeft);
    const before = goal();
    this.setLeftGoal(before - distance);
    this.settle();
    if (isFine) {
      this.left.value += goal() - before;
    }
  }

  private moveToRest(direction: number, reach?: number): boolean {
    const shift =
      this.isDragged || this.isOverview
        ? undefined
        : restNear(this.placedFrom(this.normalLeft), this.window.width, {
            direction,
            ...(reach === undefined ? {} : { reach }),
          });
    if (shift === undefined) {
      return false;
    }
    this.normalLeft += shift;
    this.settle();
    return true;
  }

  private toStripX(clientX: number): number {
    return clientX - (this.viewport?.getBoundingClientRect().left ?? 0);
  }

  private followWideningPointer(): void {
    const { widened } = this;
    const index = indexOfPlace(this.places, widened?.uri);
    const [sheet] = this.places[index] ?? [];
    const spot = this.layoutInNormal().places[index];
    if (!widened || !sheet || !spot) {
      return;
    }
    const start = this.normalLeft + spot.left;
    const wanted = this.toStripX(widened.pointerX) - widened.grabbedAt - start;
    const caught = widened.isPair
      ? this.catchShare(widened, wanted)
      : this.catchWidth(widened, sheet, wanted);
    this.measure();
    const width = this.layoutInNormal().sheets.get(sheet.uri)?.width ?? 0;
    this.view.patch({ caught: caught && { name: caught.name, left: start + width } });
  }

  private catchShare(
    widened: WidenedSheet,
    wanted: number,
  ): { readonly name: undefined } | undefined {
    const room = fullWidth(this.window.width) - PAIR_GAP;
    const caught = CATCHING_SHARES.find((share) => Math.abs(share * room - wanted) < WIDTH_CATCH);
    widened.size = { share: shareWithin(caught ?? wanted / room, this.window.width) };
    return caught === undefined ? undefined : { name: undefined };
  }

  private catchWidth(
    widened: WidenedSheet,
    sheet: Sheet,
    wanted: number,
  ): { readonly name: CatchingWidth } | undefined {
    const widths = catchingWidths(this.options.contentOf(sheet), this.window.width);
    const names = Object.keys(widths) as CatchingWidth[];
    const name = names.find((candidate) => Math.abs(widths[candidate] - wanted) < WIDTH_CATCH);
    const byHand = Math.max(1, Math.round(wanted));
    widened.size = { width: name === "normal" ? undefined : (name ?? byHand) };
    return name && { name };
  }

  private widenPastWindow(seconds: number): boolean {
    const { widened } = this;
    if (widened?.size === undefined || widened.isPair) {
      return false;
    }
    const past = widened.slidesWithin - (this.window.width - this.toStripX(widened.pointerX));
    widened.secondsAtEdge = past > 0 ? widened.secondsAtEdge + seconds : 0;
    if (past <= 0) {
      return false;
    }
    if (widened.secondsAtEdge < SLIDES_AFTER_SECONDS) {
      return true;
    }
    this.normalLeft -= WIDEN_SPEED * Math.min(1, past / FULL_SPEED_PAST) * seconds;
    this.followWideningPointer();
    return true;
  }

  private carryTowardsEdge(seconds: number): boolean {
    const { hand } = this;
    if (!hand || hand.point.isOverList) {
      return false;
    }
    const { x } = hand.point;
    const direction = x < CARRY_EDGE ? 1 : this.window.width - x < CARRY_EDGE ? -1 : 0;
    const isTooWide = this.layoutInOverview().width > overviewRoom(this.window.width);
    if (direction === 0 || !isTooWide) {
      return false;
    }
    const before = this.overviewLeft;
    this.moveOverviewTo(before + direction * CARRY_SPEED * seconds);
    this.left.value += this.overviewLeft - before;
    hand.aim(this.overviewLeft);
    return this.overviewLeft !== before;
  }

  private runFrame(now: number): void {
    this.frameRequest = undefined;
    const isCalm = this.options.isCalm();
    const seconds = frameSeconds(now - this.lastFrameAt);
    const isMoving = this.moveEverything(seconds, isCalm ? 1 : easedPart(seconds));
    this.drawEverything(!isMoving || isCalm);
    if (isMoving) {
      this.lastFrameAt = now;
      this.frameRequest ??= requestAnimationFrame((next) => this.runFrame(next));
    }
  }

  private moveEverything(seconds: number, part: number): boolean {
    const isCalm = part === 1;
    const results = [
      this.widenPastWindow(seconds),
      this.carryTowardsEdge(seconds),
      this.moveStrip(part, seconds),
      isCalm
        ? Object.assign(this.bounce, still()).value !== 0
        : !this.isDragged && springTowards(this.bounce, 0, SLIDING, seconds),
      this.hand?.slowDown(isCalm ? 1 : seconds) ?? false,
      this.moveLens(part),
    ];
    const layout = this.isOverview ? undefined : this.layoutInNormal();
    const shown = this.isOverview ? this.shownOverview() : undefined;
    for (const [uri, standing] of this.standing) {
      const goal = this.goalFor(uri, shown, layout);
      if (goal) {
        standing.now ??= this.startOf(uri, goal);
        const isHeld = this.hand?.uri === uri;
        const own = this.widened ? 1 : isHeld && !isCalm ? easedPart(seconds, HAND_RATE) : part;
        results.push(standing.easeTo(goal, own));
      }
    }
    return results.includes(true);
  }

  private moveLens(part: number): boolean {
    const { closeUp, inFront } = this;
    const page = inFront && this.options.pageAt(inFront.uri);
    if (!inFront || !page) {
      return false;
    }
    if (closeUp) {
      inFront.lens.stayFilled(roomOf(page));
    }
    return inFront.lens.ease(part);
  }

  private startOf(uri: DocumentUri, goal: Stance): Stance {
    const { arriving } = this;
    if (arriving?.uri === uri) {
      this.arriving = undefined;
      return arriving.stance;
    }
    return { ...goal, top: goal.top + NEW_SHEET_RISE };
  }

  private goalFor(
    uri: DocumentUri,
    shown: ShownOverview | undefined,
    normal: LaidOut | undefined,
  ): Stance | undefined {
    const size = shown?.joined?.uri === uri ? shown.joined.size : this.sizeOf(uri);
    const spot = (shown?.layout ?? normal)?.sheets.get(uri);
    if (!size || !spot) {
      return undefined;
    }
    if (this.hand?.uri === uri) {
      return this.stanceInHand(this.hand, size);
    }
    if (this.closeUp?.uri === uri) {
      const filled = withNotes(this.window.width, size.notes > 0);
      return { ...filled, left: -this.left.value, top: 0, zoom: 1, tilt: 0 };
    }
    return {
      ...size,
      left: spot.left,
      top: shown ? OVERVIEW_ROOM_ABOVE : ROOM_ABOVE,
      zoom: shown ? this.zoom : 1,
      tilt: 0,
    };
  }

  private sizeInHand(uri: DocumentUri): SheetSize {
    const width = fullWidth(this.window.width) / 2;
    return this.sizeOf(uri) ?? withNotes(width, false);
  }

  private stanceInHand(hand: SheetInHand, size: SheetSize): Stance {
    const { zoom, height } = this.laidOutInHand(hand.uri);
    const { point, grabbedAt } = hand;
    return {
      ...size,
      left: point.x - grabbedAt.x * size.whole * zoom - this.left.value,
      top: point.y - Math.min(grabbedAt.y * height * zoom, HAND_HOLDS_AT),
      zoom,
      tilt: this.options.isCalm() ? 0 : hand.tilt,
    };
  }

  private moveStrip(part: number, seconds: number): boolean {
    if (this.isDragged || this.closeUp) {
      return false;
    }
    if (this.isGliding && !this.isOverview) {
      const { left } = this;
      const { smallest, largest } = this.restsFrom(left.value);
      const limits = { smallest: left.value + smallest, largest: left.value + largest };
      const isGliding = glideWithin(left, limits, seconds);
      const lands = this.landing !== undefined && Math.abs(left.speed) < LANDING_SPEED;
      this.isGliding = isGliding && !lands;
      this.normalLeft = lands && this.landing !== undefined ? this.landing : left.value;
      return true;
    }
    const goal = this.isOverview ? this.overviewLeft : this.normalLeft;
    const isMoving = this.left.value !== goal;
    this.left.value = this.widened ? goal : easeTowards(this.left.value, goal, part, 0.2);
    return isMoving;
  }

  private drawEverything(isAtRest = false): void {
    if (!this.world) {
      return;
    }
    const becomeText = this.chooseHowToDraw(isAtRest);
    this.isBetweenViews &&= !isAtRest;
    this.world.toggleAttribute("data-lifted", !this.isOverview || this.isBetweenViews);
    for (const [uri, standing] of this.standing) {
      standing.draw(this.left.value, this.hand?.uri === uri ? 0 : this.bounce.value);
    }
    this.drawLens(isAtRest);
    for (const uri of becomeText) {
      this.options.showAsPicture(uri, false);
    }
    this.scrollToHeldLine();
    if (isAtRest) {
      this.heldLine = undefined;
    }
    const dropping = this.hand?.target?.kind;
    if (this.view.get().dropping !== dropping) {
      this.view.patch({ dropping });
    }
    for (const listener of this.frameListeners) {
      listener();
    }
  }

  private drawLens(isAtRest: boolean): void {
    const page = this.inFront && this.options.pageAt(this.inFront.uri);
    if (page) {
      this.inFront?.lens.draw(page);
      this.options.onPageMoved();
    }
    if (isAtRest && !this.closeUp) {
      this.putInFront(undefined);
    }
  }

  private chooseHowToDraw(isAtRest: boolean): readonly DocumentUri[] {
    const becomeText: DocumentUri[] = [];
    if (this.isOverview) {
      for (const [uri, standing] of this.standing) {
        if (!standing.isPicture) {
          standing.isPicture = true;
          this.options.showAsPicture(uri, true);
        }
      }
    }
    const mayRedrawAll = isAtRest || !this.isBetweenViews;
    const waiting = this.nearestTheMiddle().filter(([, standing]) => {
      const isNear = this.isOverview || (standing.now?.zoom ?? 1) >= NEAR_ENOUGH_TO_TYPE;
      return isNear || mayRedrawAll;
    });
    let redrawn = 0;
    for (const [uri, standing] of waiting) {
      const goal = this.laidOutGoal(uri);
      const isDone =
        standing.laidOut.zoom === goal.zoom &&
        standing.laidOut.height === goal.height &&
        standing.isPicture === this.isOverview;
      if (!isDone && (mayRedrawAll || redrawn < SHEETS_REDRAWN_PER_FRAME)) {
        redrawn++;
        standing.laidOut = goal;
        if (standing.isPicture && !this.isOverview) {
          standing.isPicture = false;
          becomeText.push(uri);
        }
      }
    }
    return becomeText;
  }

  private nearestTheMiddle(): readonly (readonly [DocumentUri, StandingSheet])[] {
    if (!this.isBetweenViews) {
      return [...this.standing];
    }
    const middle = this.window.width / 2 - this.left.value;
    const distance = ({ now }: StandingSheet): number =>
      now ? Math.abs(now.left + (now.whole * now.zoom) / 2 - middle) : Infinity;
    return [...this.standing].toSorted(([, one], [, other]) => distance(one) - distance(other));
  }

  private laidOutGoal(uri: DocumentUri): LaidOutAt {
    if (this.hand?.uri === uri) {
      return this.laidOutInHand(uri);
    }
    if (this.closeUp?.uri === uri) {
      return { zoom: 1, height: this.window.height };
    }
    return this.isOverview
      ? this.laidOutInOverview(uri)
      : { zoom: 1, height: heightInNormal(this.window) };
  }

  private laidOutInOverview(uri: DocumentUri): LaidOutAt {
    const height = heightInOverview(this.window, this.zoom, this.contentHeights.get(uri) ?? 0);
    return { zoom: this.zoom, height: height / this.zoom };
  }

  private laidOutInHand(uri: DocumentUri): LaidOutAt {
    const zoom = this.zoom * HAND_SCALE;
    const wanted = (this.contentHeights.get(uri) ?? 0) * zoom + HEADER_HEIGHT;
    const height = Math.max(SMALLEST_IN_HAND, Math.min(LARGEST_IN_HAND, wanted));
    return { zoom, height: height / zoom };
  }

  private scrollToHeldLine(): void {
    const now = this.heldLine && this.standing.get(this.heldLine.uri)?.now;
    if (this.heldLine && now) {
      const { scroller, line, below, sheetTop } = this.heldLine;
      scroller.scrollTo(Math.max(0, line - (below + sheetTop - now.top) / now.zoom));
    }
  }
}

function roomOf(page: HTMLElement): Size {
  return { width: page.offsetWidth, height: page.offsetHeight };
}

function middleOf(page: HTMLElement): Point {
  return { x: page.offsetWidth / 2, y: page.offsetHeight / 2 };
}

function around(boxes: readonly Box[]): Box {
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  const right = Math.max(...boxes.map((box) => box.left + box.width));
  const bottom = Math.max(...boxes.map((box) => box.top + box.height));
  return {
    left: left - FRAME_ROOM,
    top: top - FRAME_ROOM,
    width: right - left + 2 * FRAME_ROOM,
    height: bottom - top + 2 * FRAME_ROOM,
  };
}
