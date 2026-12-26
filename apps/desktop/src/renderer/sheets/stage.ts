import type { Point } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { nextPaint } from "../shared/next-paint.ts";
import { Store } from "../shared/store.ts";
import {
  MOST_SHOWN,
  NOTHING_OPEN,
  partOf,
  sheetAt,
  shownWith,
  type Arrangement,
  type PartOfWindow,
} from "./arrangement.ts";
import {
  targetInBar,
  targetInPair,
  targetInStash,
  targetInWindow,
  type DropTarget,
} from "./drop-targets.ts";
import { Lens, pinchedZoom, steppedZoom } from "./lens.ts";
import { HAND_RATE, easeTowards, easedPart, frameSeconds } from "./motion.ts";
import { SheetInHand, type HandPoint } from "./sheet-in-hand.ts";
import { StandingSheet, type LaidOutAt, type Stance } from "./standing-sheet.ts";
import {
  cardBoxAt,
  cardIndexAt,
  furthestScroll,
  layOutStash,
  scrollToSee,
  visibleStashRange,
  type StashLayout,
  type StashRange,
} from "./stash-layout.ts";
import { SwipeUp } from "./swipe-up.ts";
import { msUntilOver, type WheelStep } from "./wheel-steps.ts";
import {
  PAGE_WIDTH,
  PAIR_GAP,
  ROOM_ABOVE,
  SIDE_ROOM,
  fullWidth,
  heightOfSheet,
  shareWithin,
  slotsIn,
  withNotes,
  type Box,
  type SheetSize,
  type Size,
  type Slot,
} from "./window-layout.ts";

const MOVING = "data-moving";
const NEW_SHEET_RISE = 16;
const WIDTH_IN_HAND = 230;
const HEIGHT_IN_HAND = 168;
const HAND_HOLDS_AT = 24;
const SCROLL_EDGE = 46;
const SCROLL_SPEED = 600;
const SHARE_CATCH = 9;
const SHARE_STEP = 0.02;
const CATCHING_SHARES = [1 / 3, 1 / 2, 2 / 3];
const NEAR_ENOUGH_TO_TYPE = 0.5;
const SHEETS_REDRAWN_PER_FRAME = 2;
const NEARLY_OPEN = 0.001;
const CLEAR_OF_WINDOW = 30;
const LEAVING_OFFSCREEN_MARGIN = 20;
const LEAVING_RATE = 13;
const PULL_THAT_SHRINKS_AWAY = 1_300;

export interface StageView {
  readonly isStashOpen: boolean;
  readonly visibleStashRange: StashRange | undefined;
  readonly leavingUris: readonly DocumentUri[];
  readonly closeUp: { readonly uri: DocumentUri; readonly zoom: number } | undefined;
  readonly heldUri: DocumentUri | undefined;
  readonly isFromList: boolean;
  readonly dropping: DropTarget["kind"] | undefined;
  readonly aimedAt: PartOfWindow | undefined;
  readonly pulledUri: DocumentUri | undefined;
  readonly isShareCaught: boolean;
  readonly isPuttingAway: boolean;
}

export interface StageOptions {
  readonly arrangement: Store<Arrangement>;
  readonly stashOrder: () => readonly DocumentUri[];
  readonly hasNotes: (uri: DocumentUri) => boolean;
  readonly showAsPicture: (uri: DocumentUri, isPicture: boolean) => void;
  readonly isCalm: () => boolean;
  readonly pageAt: (uri: DocumentUri) => HTMLElement | undefined;
  readonly onPageMoved: () => void;
  readonly renderNow: (change: () => void) => void;
  readonly onDropped: (uri: DocumentUri, target: DropTarget) => void;
  readonly onPulledUp: (uri: DocumentUri) => void;
  readonly onShared: (share: number) => void;
  readonly onStashLeft: () => void;
}

export interface StashFrame {
  readonly openness: number;
  readonly layout: StashLayout;
}

interface Sharing {
  readonly grabbedAt: number;
  share: number;
}

interface PlaceInWindow extends Slot {
  readonly at: PartOfWindow;
}

interface Frame {
  readonly slots: ReadonlyMap<DocumentUri, PlaceInWindow>;
  readonly order: readonly DocumentUri[];
  readonly layout: StashLayout;
}

export class Stage {
  readonly view = new Store<StageView>({
    isStashOpen: false,
    visibleStashRange: undefined,
    leavingUris: [],
    closeUp: undefined,
    heldUri: undefined,
    isFromList: false,
    dropping: undefined,
    aimedAt: undefined,
    pulledUri: undefined,
    isShareCaught: false,
    isPuttingAway: false,
  });
  private readonly options: StageOptions;
  private readonly standing = new Map<DocumentUri, StandingSheet>();
  private readonly frameListeners = new Set<() => void>();
  private readonly swipe = new SwipeUp();
  private window: Size = { width: 1_200, height: 800 };
  private arrangement: Arrangement = NOTHING_OPEN;
  private viewport: HTMLElement | undefined;
  private world: HTMLElement | undefined;
  private openness = 0;
  private lastLayout:
    | { readonly count: number; readonly window: Size; readonly layout: StashLayout }
    | undefined;
  private scroll = 0;
  private scrollGoal = 0;
  private closeUpUri: DocumentUri | undefined;
  private inFront: { readonly uri: DocumentUri; readonly lens: Lens } | undefined;
  private hand: SheetInHand | undefined;
  private arriving: { readonly uri: DocumentUri; readonly stance: Stance } | undefined;
  private readonly leaving = new Map<DocumentUri, Stance>();
  private sharing: Sharing | undefined;
  private letGoTimer: ReturnType<typeof setTimeout> | undefined;
  private isChanging = false;
  private frameRequest: number | undefined;
  private lastFrameAt = 0;

  constructor(options: StageOptions) {
    this.options = options;
  }

  get isStashOpen(): boolean {
    return this.view.get().isStashOpen;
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
      viewport.removeAttribute(MOVING);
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
    if (this.world && this.arrangement === this.options.arrangement.get()) {
      this.placeFreshSheet(uri, standing, this.frame());
    }
    return () => {
      if (this.standing.get(uri) === standing) {
        this.standing.delete(uri);
        this.options.showAsPicture(uri, false);
      }
    };
  }

  sheetHeight(): number {
    return heightOfSheet(this.window);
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
      this.viewport?.setAttribute(MOVING, "");
      this.frameRequest = requestAnimationFrame((now) => this.runFrame(now));
    }
  }

  relayout(): void {
    this.followArrangement();
    this.scrollTo(this.scrollGoal);
    this.syncMountedSheets();
    if (this.world) {
      const frame = this.frame();
      for (const [uri, standing] of this.standing) {
        if (standing.now === undefined) {
          this.placeFreshSheet(uri, standing, frame);
        }
      }
    }
    this.wake();
  }

  startInWindow(): void {
    this.options.renderNow(() =>
      this.view.patch({ isStashOpen: false, visibleStashRange: undefined, leavingUris: [] }),
    );
    this.followArrangement();
    this.moveEverything(0, 1);
    this.drawEverything(true);
  }

  isReadable(uri: DocumentUri): boolean {
    return !this.isStashOpen && this.arrangement.shown.includes(uri);
  }

  openStash(): void {
    this.leaveCloseUp();
    this.stopSharing(true);
    this.letGoOfPull();
    this.followArrangement();
    this.switchTo(true);
    this.hand?.aim();
    this.wake();
  }

  leaveStash(): void {
    this.putBack();
    if (this.isStashOpen) {
      this.options.onStashLeft();
    }
    this.followArrangement();
    this.switchTo(false);
    this.wake();
  }

  showWindow(uri: DocumentUri): void {
    if (this.closeUpUri !== uri) {
      this.leaveCloseUp();
    }
    this.leaveStash();
    this.becomeTextNow(uri);
  }

  scrollStash(distance: number): void {
    this.scrollTo(this.scrollGoal + distance);
    this.hand?.aim();
    this.wake();
  }

  seeCard(uri: DocumentUri): void {
    const { order, layout } = this.frame();
    const index = order.indexOf(uri);
    if (index !== -1) {
      this.scrollTo(scrollToSee(layout, index, this.scrollGoal));
      this.wake();
    }
  }

  columnsInStash(): number {
    return this.frame().layout.columns;
  }

  showCloseUp(uri: DocumentUri): void {
    this.putBack();
    this.stopSharing(true);
    this.showWindow(uri);
    if (this.closeUpUri !== undefined || !this.arrangement.shown.includes(uri)) {
      return;
    }
    this.closeUpUri = uri;
    this.putInFront({ uri, lens: new Lens() });
    this.changeRoom(() => this.view.patch({ closeUp: { uri, zoom: 1 } }));
    this.wake();
  }

  leaveCloseUp(): boolean {
    if (this.closeUpUri === undefined) {
      return false;
    }
    this.closeUpUri = undefined;
    this.inFront?.lens.putAway();
    this.changeRoom(() => this.view.patch({ closeUp: undefined }));
    this.wake();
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

  pickUp(
    uri: DocumentUri,
    point: HandPoint,
    grabbedAt: { readonly x: number; readonly y: number },
  ): void {
    this.letGoOfPull();
    this.leaveCloseUp();
    this.followArrangement();
    const isNew = sheetAt(this.arrangement, uri) === undefined;
    this.hand = new SheetInHand({
      uri,
      point,
      grabbedAt,
      isNew,
      aimAt: (hand) => this.targetUnder(hand),
      onTarget: () => this.wake(),
    });
    this.isChanging = true;
    this.view.patch({ heldUri: uri, isFromList: this.hand.isFromList });
    this.wake();
  }

  aim(point: HandPoint): void {
    if (this.hand) {
      this.hand.moveTo(point);
      this.wake();
    }
  }

  drop(): void {
    const { hand } = this;
    if (!hand) {
      return;
    }
    const { wanted, uri, isNew } = hand;
    this.arriving = isNew ? { uri, stance: this.stanceInHand(hand) } : undefined;
    this.emptyHand();
    this.standing.get(uri)?.letSpring();
    if (wanted && wanted.kind !== "home") {
      this.options.onDropped(uri, wanted);
      this.followArrangement();
    }
    this.wake();
  }

  putBack(): boolean {
    const { hand } = this;
    if (!hand) {
      return false;
    }
    this.emptyHand();
    this.standing.get(hand.uri)?.letSpring();
    this.wake();
    return true;
  }

  pullUp(uri: DocumentUri, wheelStep: WheelStep, atMs: number): void {
    clearTimeout(this.letGoTimer);
    const step = this.swipe.turn(wheelStep, atMs);
    if (step === "after it" || this.hand || this.sharing || !this.isReadable(uri)) {
      return;
    }
    if (step === "far enough") {
      this.view.patch({ pulledUri: undefined });
      this.options.onPulledUp(uri);
      return;
    }
    this.isChanging = true;
    this.view.patch({ pulledUri: this.swipe.pulled > 0 ? uri : undefined });
    this.letGoTimer = setTimeout(() => this.letGoOfPull(), msUntilOver(wheelStep));
    this.wake();
  }

  startSharing(clientX: number): void {
    const [left] = this.arrangement.shown;
    const slot = left && this.slotsNow().get(left);
    if (!slot || this.arrangement.shown.length < MOST_SHOWN || this.isStashOpen) {
      return;
    }
    this.sharing = {
      grabbedAt: this.toDeskX(clientX) - slot.left - slot.size.whole,
      share: this.arrangement.share,
    };
  }

  shareTo(clientX: number): void {
    if (this.sharing) {
      const room = fullWidth(this.window.width) - PAIR_GAP;
      const wanted = this.toDeskX(clientX) - this.sharing.grabbedAt - SIDE_ROOM;
      const caught = CATCHING_SHARES.find((share) => Math.abs(share * room - wanted) < SHARE_CATCH);
      this.sharing.share = shareWithin(caught ?? wanted / room, this.window.width);
      this.view.patch({ isShareCaught: caught !== undefined });
      this.wake();
    }
  }

  stopSharing(isCancelled = false): boolean {
    const { sharing } = this;
    if (!sharing) {
      return false;
    }
    this.sharing = undefined;
    this.view.patch({ isShareCaught: false });
    if (!isCancelled) {
      this.options.onShared(sharing.share);
    }
    this.relayout();
    return true;
  }

  nudgeShare(direction: number): void {
    const share = this.arrangement.share + direction * SHARE_STEP;
    this.options.onShared(shareWithin(share, this.window.width));
    this.relayout();
  }

  handPoint(): HandPoint | undefined {
    return this.hand?.point;
  }

  dropMarks(): { readonly home: Box | undefined; readonly mark: Box | undefined } {
    const { hand } = this;
    if (!hand) {
      return { home: undefined, mark: undefined };
    }
    const { target, uri } = hand;
    const { slots, order, layout } = this.frame();
    const slot = slots.get(uri);
    const index = order.indexOf(uri);
    const card = this.isStashOpen && index !== -1 ? this.cardBox(layout, index) : undefined;
    if (target?.kind === "window") {
      return { home: card, mark: slot && this.boxInWindow(slot) };
    }
    if (target?.kind === "stash") {
      return { home: undefined, mark: card };
    }
    return { home: slot ? this.boxInWindow(slot) : card, mark: undefined };
  }

  stashFrame(): StashFrame {
    return { openness: this.openness, layout: this.layOutStashNow() };
  }

  private cardBox(layout: StashLayout, index: number): Box {
    const box = cardBoxAt(layout, index);
    return { ...box, top: box.top - this.scroll - (1 - this.openness) * this.window.height };
  }

  private boxInWindow({ left, size, at }: PlaceInWindow): Box {
    return this.isStashOpen
      ? this.layOutStashNow().parts[at]
      : { left, top: ROOM_ABOVE, width: size.whole, height: heightOfSheet(this.window) };
  }

  private targetUnder(hand: SheetInHand): DropTarget {
    const { x, y } = hand.point;
    const { arrangement } = this;
    const { shown } = arrangement;
    if (!this.isStashOpen) {
      if (hand.stashEdge.isReachedAt(y)) {
        return { kind: "away" };
      }
      const isOfPair = shown.length === MOST_SHOWN && shown.includes(hand.uri);
      const aim = isOfPair ? targetInPair : targetInWindow;
      return aim(x / this.window.width, arrangement, hand.uri);
    }
    const layout = this.layOutStashNow();
    if (y >= layout.bar.top) {
      return targetInBar(x / this.window.width, arrangement, hand.uri);
    }
    const places = this.options.stashOrder();
    const last = places.includes(hand.uri) ? places.length - 1 : places.length;
    const index = cardIndexAt(layout, x, y + this.scrollGoal, last);
    return targetInStash(index, { places, heldUri: hand.uri });
  }

  private becomeTextNow(uri: DocumentUri): void {
    const standing = this.standing.get(uri);
    const frame = this.frame();
    const goal = this.laidOutGoal(uri, frame);
    if (standing?.isPicture && goal && !this.isPictureNow(uri)) {
      const stanceGoal = this.goalFor(uri, frame);
      if (stanceGoal) {
        this.syncCompactStance(uri, standing, stanceGoal, frame);
      }
      standing.laidOut = goal;
      standing.isPicture = false;
      standing.draw();
      this.options.showAsPicture(uri, false);
    }
  }

  private windowResized(): void {
    if (this.viewport) {
      this.putBack();
      this.measureRoom();
      this.scrollTo(this.scrollGoal);
      this.syncMountedSheets();
      this.wake();
    }
  }

  private measureRoom(): void {
    if (this.viewport) {
      this.window = { width: this.viewport.clientWidth, height: this.viewport.clientHeight };
    }
  }

  private changeRoom(change: () => void): void {
    const leftOf = (): number => this.viewport?.getBoundingClientRect().left ?? 0;
    const before = leftOf();
    this.options.renderNow(change);
    const moved = before - leftOf();
    for (const standing of this.standing.values()) {
      standing.moveSideways(moved);
    }
    this.measureRoom();
  }

  private changeLens(change: (lens: Lens, page: HTMLElement) => void): void {
    const { closeUpUri: uri, inFront } = this;
    const page = uri === undefined ? undefined : this.options.pageAt(uri);
    if (uri === undefined || !inFront || !page) {
      return;
    }
    change(inFront.lens, page);
    const { zoom } = inFront.lens;
    if (zoom !== this.view.get().closeUp?.zoom) {
      this.view.patch({ closeUp: { uri, zoom } });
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

  followArrangement(): void {
    const arrangement = this.options.arrangement.get();
    const before = this.arrangement;
    if (arrangement === before) {
      return;
    }
    this.arrangement = arrangement;
    const { shown } = arrangement;
    if (this.closeUpUri !== undefined && !shown.includes(this.closeUpUri)) {
      this.leaveCloseUp();
    }
    if (this.hand && !this.hand.isNew && !sheetAt(arrangement, this.hand.uri)) {
      this.putBack();
    }
    this.isChanging = true;
    for (const uri of before.shown) {
      if (!shown.includes(uri) && !this.isStashOpen && sheetAt(arrangement, uri)) {
        this.startLeaving(uri);
      }
    }
    for (const uri of shown) {
      const standing = this.standing.get(uri);
      standing?.element.removeAttribute("data-away");
      this.arrived(uri);
    }
    const isPuttingAway = this.leaving.size > 0 && shown.length < before.shown.length;
    this.view.patch({ isPuttingAway });
    this.syncMountedSheets();
  }

  private startLeaving(uri: DocumentUri): void {
    const standing = this.standing.get(uri);
    if (!standing?.now) {
      return;
    }
    const { zoom, card } = this.layOutStashNow();
    const { now } = standing;
    const size = withNotes(PAGE_WIDTH, this.options.hasNotes(uri));
    const middle = now.left + (now.whole * now.zoom) / 2;
    const left = middle - (size.whole * zoom) / 2;
    this.leaving.set(uri, { ...size, left, top: -card.height - CLEAR_OF_WINDOW, zoom, tilt: 0 });
    standing.stopSpringing();
    standing.element.setAttribute("data-leaving", "");
  }

  private arrived(uri: DocumentUri): void {
    if (this.leaving.delete(uri)) {
      this.standing.get(uri)?.element.removeAttribute("data-leaving");
    }
  }

  private switchTo(isStashOpen: boolean): void {
    if (this.isStashOpen === isStashOpen) {
      return;
    }
    this.isChanging = true;
    if (isStashOpen) {
      this.arriving = undefined;
      this.scroll = 0;
      this.scrollGoal = 0;
      [...this.leaving.keys()]
        .filter((uri) => !this.isLarge(uri))
        .forEach((uri) => this.arrived(uri));
    }
    const nextRange = isStashOpen || this.openness > 0 ? this.visibleStashRangeNow() : undefined;
    const leavingUris = [...this.leaving.keys()];
    this.options.renderNow(() =>
      this.view.patch({ isStashOpen, visibleStashRange: nextRange, leavingUris }),
    );
  }

  private isLarge(uri: DocumentUri): boolean {
    return (this.standing.get(uri)?.now?.zoom ?? 0) >= NEAR_ENOUGH_TO_TYPE;
  }

  private emptyHand(): void {
    this.hand?.letGo();
    this.hand = undefined;
    this.isChanging = true;
    this.view.patch({
      heldUri: undefined,
      isFromList: false,
      dropping: undefined,
      aimedAt: undefined,
    });
  }

  private letGoOfPull(): void {
    clearTimeout(this.letGoTimer);
    const { pulledUri } = this.view.get();
    if (pulledUri !== undefined) {
      this.view.patch({ pulledUri: undefined });
      this.standing.get(pulledUri)?.letSpring();
      this.wake();
    }
  }

  private toDeskX(clientX: number): number {
    return clientX - (this.viewport?.getBoundingClientRect().left ?? 0);
  }

  private scrollTo(wanted: number): void {
    this.scrollGoal = Math.max(0, Math.min(furthestScroll(this.layOutStashNow()), wanted));
  }

  private layOutStashNow(): StashLayout {
    const places = this.options.stashOrder();
    const isAdded = this.hand !== undefined && !places.includes(this.hand.uri);
    const count = places.length + (isAdded ? 1 : 0);
    const { window, lastLayout } = this;
    if (lastLayout?.count === count && lastLayout.window === window) {
      return lastLayout.layout;
    }
    const layout = layOutStash(count, window);
    this.lastLayout = { count, window, layout };
    return layout;
  }

  private slotsNow(): ReadonlyMap<DocumentUri, PlaceInWindow> {
    const { arrangement, hand } = this;
    const share = this.sharing?.share ?? arrangement.share;
    const now = this.placesIn({ ...arrangement, share });
    if (hand?.target?.kind !== "window") {
      return now;
    }
    return new Map([...now, ...this.placesIn(shownWith(arrangement, hand.uri, hand.target.at))]);
  }

  private placesIn(
    inWindow: Pick<Arrangement, "shown" | "share" | "loneAt">,
  ): ReadonlyMap<DocumentUri, PlaceInWindow> {
    const slots = slotsIn(this.window.width, inWindow, this.options.hasNotes);
    return new Map(
      [...slots].map(([uri, slot]) => [uri, { ...slot, at: partOf(inWindow, uri) ?? "full" }]),
    );
  }

  private orderNow(): readonly DocumentUri[] {
    const places = this.options.stashOrder();
    const { hand } = this;
    if (hand?.target?.kind !== "stash") {
      return places;
    }
    const { before } = hand.target;
    const others = places.filter((uri) => uri !== hand.uri);
    const index = before === undefined ? -1 : others.indexOf(before);
    return others.toSpliced(index === -1 ? others.length : index, 0, hand.uri);
  }

  private frame(): Frame {
    return { slots: this.slotsNow(), order: this.orderNow(), layout: this.layOutStashNow() };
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
    if (this.frameRequest === undefined) {
      this.viewport?.removeAttribute(MOVING);
    }
  }

  private moveEverything(seconds: number, part: number): boolean {
    const isCalm = part === 1;
    const results = [
      this.scrollTowardsHand(seconds),
      this.moveStash(part),
      this.hand?.slowDown(isCalm ? 1 : seconds) ?? false,
      this.moveLens(part),
    ];
    const frame = this.frame();
    for (const [uri, standing] of this.standing) {
      results.push(this.moveSheet(uri, standing, frame, isCalm ? undefined : seconds));
    }
    return results.includes(true);
  }

  private moveSheet(
    uri: DocumentUri,
    standing: StandingSheet,
    frame: Frame,
    seconds: number | undefined,
  ): boolean {
    const goal = this.goalFor(uri, frame);
    if (!goal) {
      return false;
    }
    const isCompact = this.isCompactCard(uri, frame);
    if (standing.now === undefined) {
      standing.setCompact(isCompact);
      standing.now = this.startOf(uri, goal, frame);
    } else if (standing.isCompact !== isCompact) {
      this.syncCompactStance(uri, standing, goal, frame);
    }
    const followsHand = this.hand?.uri === uri || this.view.get().pulledUri === uri;
    const rate = this.leaving.has(uri) ? LEAVING_RATE : followsHand ? HAND_RATE : undefined;
    const part = this.sharing || seconds === undefined ? 1 : easedPart(seconds, rate);
    const isMoving = standing.easeTo(goal, part, seconds ?? 0);
    standing.isInPlace = !isMoving;
    return isMoving;
  }

  private moveStash(part: number): boolean {
    const goal = this.isStashOpen ? 1 : 0;
    const isMoving = this.openness !== goal || this.scroll !== this.scrollGoal;
    this.openness = easeTowards(this.openness, goal, part, NEARLY_OPEN);
    this.scroll = easeTowards(this.scroll, this.scrollGoal, part, 0.5);
    return isMoving;
  }

  private scrollTowardsHand(seconds: number): boolean {
    const { hand } = this;
    if (!hand || !this.isStashOpen || hand.point.isOverList) {
      return false;
    }
    const { grid, bar } = this.layOutStashNow();
    const { y } = hand.point;
    const isAtTop = y < grid.top;
    const isAtBottom = y > bar.top - SCROLL_EDGE && y < bar.top;
    if (!isAtTop && !isAtBottom) {
      return false;
    }
    const before = this.scrollGoal;
    this.scrollTo(before + (isAtTop ? -1 : 1) * SCROLL_SPEED * seconds);
    hand.aim();
    return this.scrollGoal !== before;
  }

  private moveLens(part: number): boolean {
    const { inFront } = this;
    const page = inFront && this.options.pageAt(inFront.uri);
    if (!inFront || !page) {
      return false;
    }
    if (this.closeUpUri !== undefined) {
      inFront.lens.stayFilled(roomOf(page));
    }
    return inFront.lens.ease(part);
  }

  private startOf(uri: DocumentUri, goal: Stance, { slots, order, layout }: Frame): Stance {
    const { arriving } = this;
    if (arriving?.uri === uri) {
      this.arriving = undefined;
      this.standing.get(uri)?.letSpring();
      return arriving.stance;
    }
    if (slots.has(uri)) {
      return { ...goal, top: goal.top + NEW_SHEET_RISE };
    }
    const index = order.indexOf(uri);
    if (index !== -1) {
      const box = this.cardBox(layout, index);
      return { ...goal, left: box.left, top: box.top };
    }
    return goal;
  }

  private placeFreshSheet(uri: DocumentUri, standing: StandingSheet, frame: Frame): void {
    const goal = this.goalFor(uri, frame);
    const laidOut = this.laidOutGoal(uri, frame);
    if (!goal || !laidOut) {
      return;
    }
    standing.setCompact(this.isCompactCard(uri, frame));
    standing.isPicture = this.isPictureNow(uri);
    if (!standing.isPicture) {
      this.options.showAsPicture(uri, false);
    }
    standing.laidOut = laidOut;
    standing.now = this.startOf(uri, goal, frame);
    standing.draw();
  }

  private isCompactCard(uri: DocumentUri, { slots }: Frame): boolean {
    return (
      !slots.has(uri) && this.hand?.uri !== uri && !this.leaving.has(uri) && this.closeUpUri !== uri
    );
  }

  private syncCompactStance(
    uri: DocumentUri,
    standing: StandingSheet,
    goal: Stance,
    frame: Frame,
  ): void {
    const isCompact = this.isCompactCard(uri, frame);
    if (standing.isCompact === isCompact) {
      return;
    }
    if (standing.now !== undefined) {
      standing.now = this.convertStance(standing.now, goal, standing.isCompact, isCompact);
    }
    standing.setCompact(isCompact);
    const laidOut = this.laidOutGoal(uri, frame);
    if (laidOut) {
      standing.laidOut = laidOut;
    }
  }

  private convertStance(
    now: Stance,
    goal: Stance,
    wasCompact: boolean,
    isCompact: boolean,
  ): Stance {
    if (wasCompact && !isCompact) {
      const targetPaper = goal.paper || PAGE_WIDTH;
      const zoom = now.paper / targetPaper;
      return {
        whole: goal.whole,
        paper: goal.paper,
        notes: goal.notes,
        left: now.left,
        top: now.top,
        zoom,
        tilt: now.tilt,
      };
    }
    const visualWhole = now.whole * now.zoom;
    const visualPaper = now.paper * now.zoom;
    return {
      whole: visualWhole,
      paper: visualPaper,
      notes: 0,
      left: now.left,
      top: now.top,
      zoom: 1,
      tilt: now.tilt,
    };
  }

  private visibleStashRangeNow(): StashRange {
    const order = this.orderNow();
    return visibleStashRange(this.layOutStashNow(), this.scroll, this.scrollGoal, order.length);
  }

  private syncMountedSheets(): void {
    const current = this.view.get();
    const nextRange =
      this.isStashOpen || this.openness > 0 ? this.visibleStashRangeNow() : undefined;
    const nextLeaving = [...this.leaving.keys()];
    const sameRange =
      (current.visibleStashRange === undefined && nextRange === undefined) ||
      (current.visibleStashRange !== undefined &&
        nextRange !== undefined &&
        current.visibleStashRange.start === nextRange.start &&
        current.visibleStashRange.end === nextRange.end);
    const sameLeaving =
      current.leavingUris.length === nextLeaving.length &&
      current.leavingUris.every((uri, index) => uri === nextLeaving[index]);
    if (!sameRange || !sameLeaving) {
      this.view.patch({ visibleStashRange: nextRange, leavingUris: nextLeaving });
    }
  }

  private goalFor(uri: DocumentUri, { slots, order, layout }: Frame): Stance | undefined {
    if (this.hand?.uri === uri) {
      return this.stanceInHand(this.hand);
    }
    if (this.closeUpUri === uri) {
      const filled = withNotes(this.window.width, this.options.hasNotes(uri));
      return { ...filled, left: 0, top: 0, zoom: 1, tilt: 0 };
    }
    const slot = slots.get(uri);
    if (slot) {
      const stance = this.stanceInWindow(slot, layout);
      return this.view.get().pulledUri === uri ? this.pulledUp(stance) : stance;
    }
    const leaving = this.isStashOpen ? undefined : this.leaving.get(uri);
    const index = order.indexOf(uri);
    if (leaving || index === -1) {
      return leaving;
    }
    const { left, top } = cardBoxAt(layout, index);
    const above = this.isStashOpen ? 0 : this.window.height;
    return {
      whole: layout.card.width,
      paper: layout.card.width,
      notes: 0,
      left,
      top: top - this.scrollGoal - above,
      zoom: 1,
      tilt: 0,
    };
  }

  private stanceInWindow({ left, size, at }: PlaceInWindow, { parts }: StashLayout): Stance {
    if (!this.isStashOpen) {
      return { ...size, left, top: ROOM_ABOVE, zoom: 1, tilt: 0 };
    }
    const part = parts[at];
    return {
      ...withNotes(PAGE_WIDTH, false),
      left: part.left,
      top: part.top,
      zoom: part.width / PAGE_WIDTH,
      tilt: 0,
    };
  }

  private pulledUp(stance: Stance): Stance {
    const { pulled } = this.swipe;
    const zoom = 1 - pulled / PULL_THAT_SHRINKS_AWAY;
    return {
      ...stance,
      left: stance.left + (stance.whole * (1 - zoom)) / 2,
      top: stance.top - pulled,
      zoom,
    };
  }

  private sizeInHand(uri: DocumentUri): SheetSize {
    const { shown, share } = this.arrangement;
    const slots = slotsIn(this.window.width, { shown, share }, this.options.hasNotes);
    return slots.get(uri)?.size ?? withNotes(PAGE_WIDTH, this.options.hasNotes(uri));
  }

  private stanceInHand(hand: SheetInHand): Stance {
    const size = this.sizeInHand(hand.uri);
    const { zoom } = this.laidOutInHand(hand.uri);
    const { point, grabbedAt } = hand;
    return {
      ...size,
      left: point.x - grabbedAt.x * size.whole * zoom,
      top: point.y - Math.min(grabbedAt.y * HEIGHT_IN_HAND, HAND_HOLDS_AT),
      zoom,
      tilt: this.options.isCalm() ? 0 : hand.tilt,
    };
  }

  private drawEverything(isAtRest = false): void {
    if (!this.world) {
      return;
    }
    const frame = this.frame();
    const becomeText = this.chooseHowToDraw(frame, isAtRest);
    this.isChanging &&= !isAtRest;
    this.world.toggleAttribute("data-lifted", !isAtRest);
    this.drawSheets(frame, isAtRest);
    this.retireFinishedLeaving(isAtRest);
    if (isAtRest) {
      this.arriving = undefined;
      this.view.patch({ isPuttingAway: false });
    }
    this.syncMountedSheets();
    this.drawLens(isAtRest);
    for (const uri of becomeText) {
      this.options.showAsPicture(uri, false);
    }
    this.sayWhatIsAimedAt();
    for (const listener of this.frameListeners) {
      listener();
    }
  }

  private retireFinishedLeaving(isAtRest: boolean): void {
    if (this.leaving.size === 0) {
      return;
    }
    for (const uri of this.leaving.keys()) {
      const standing = this.standing.get(uri);
      const isOffTop =
        standing?.now !== undefined &&
        standing.now.top + standing.laidOut.height * standing.now.zoom <= -LEAVING_OFFSCREEN_MARGIN;
      if (isAtRest || !standing || standing.isInPlace || isOffTop) {
        this.arrived(uri);
      }
    }
  }

  private drawSheets(frame: Frame, isAtRest: boolean): void {
    for (const [uri, standing] of this.standing) {
      standing.draw();
      standing.element.toggleAttribute("data-away", this.isAway(uri, frame, isAtRest));
    }
  }

  private sayWhatIsAimedAt(): void {
    const target = this.hand?.target;
    const { dropping, aimedAt } = this.view.get();
    const at = target?.kind === "window" ? target.at : undefined;
    if (dropping !== target?.kind || aimedAt !== at) {
      this.view.patch({ dropping: target?.kind, aimedAt: at });
    }
  }

  private isAway(uri: DocumentUri, { slots, order }: Frame, isAtRest: boolean): boolean {
    if (this.hand?.uri === uri || slots.has(uri)) {
      return false;
    }
    return !order.includes(uri) || (isAtRest && !this.isStashOpen);
  }

  private drawLens(isAtRest: boolean): void {
    const page = this.inFront && this.options.pageAt(this.inFront.uri);
    if (page) {
      this.inFront?.lens.draw(page);
      this.options.onPageMoved();
    }
    if (isAtRest && this.closeUpUri === undefined) {
      this.putInFront(undefined);
    }
  }

  private isPictureNow(uri: DocumentUri): boolean {
    return this.hand?.uri === uri || (!this.isReadable(uri) && !this.leaving.has(uri));
  }

  private chooseHowToDraw(frame: Frame, isAtRest: boolean): readonly DocumentUri[] {
    const becomeText: DocumentUri[] = [];
    const mayRedrawAll = isAtRest || !this.isChanging;
    let redrawn = 0;
    for (const [uri, standing] of this.standing) {
      const isPicture = this.isPictureNow(uri);
      if (isPicture && !standing.isPicture) {
        standing.isPicture = true;
        this.options.showAsPicture(uri, true);
      }
      const goal = this.laidOutGoal(uri, frame);
      const isNear = isPicture || (standing.now?.zoom ?? 1) >= NEAR_ENOUGH_TO_TYPE;
      const isItsTurn = mayRedrawAll || (isNear && redrawn < SHEETS_REDRAWN_PER_FRAME);
      if (goal && isItsTurn && !standing.isDrawnAs(goal, isPicture)) {
        redrawn++;
        standing.laidOut = goal;
        if (standing.isPicture !== isPicture) {
          standing.isPicture = false;
          becomeText.push(uri);
        }
      }
    }
    return becomeText;
  }

  private laidOutGoal(uri: DocumentUri, { slots, order, layout }: Frame): LaidOutAt | undefined {
    if (this.hand?.uri === uri) {
      return this.laidOutInHand(uri);
    }
    if (this.closeUpUri === uri) {
      return { zoom: 1, height: this.window.height };
    }
    const slot = slots.get(uri);
    if (slot && this.isStashOpen) {
      const { width, height } = layout.parts[slot.at];
      const zoom = width / PAGE_WIDTH;
      return { zoom, height: height / zoom };
    }
    if (slot) {
      return { zoom: 1, height: heightOfSheet(this.window) };
    }
    return order.includes(uri) ? { zoom: 1, height: layout.card.height } : undefined;
  }

  private laidOutInHand(uri: DocumentUri): LaidOutAt {
    const zoom = WIDTH_IN_HAND / this.sizeInHand(uri).whole;
    return { zoom, height: HEIGHT_IN_HAND / zoom };
  }
}

function roomOf(page: HTMLElement): Size {
  return { width: page.offsetWidth, height: page.offsetHeight };
}

function middleOf(page: HTMLElement): Point {
  return { x: page.offsetWidth / 2, y: page.offsetHeight / 2 };
}
