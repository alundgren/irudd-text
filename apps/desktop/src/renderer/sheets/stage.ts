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
import {
  FILE_LIST_RATE,
  HAND_RATE,
  SETTLING_RATE,
  STASH_RATE,
  easeTowards,
  easedPart,
  frameSeconds,
  springTowards,
  still,
} from "./motion.ts";
import { SheetInHand, type HandPoint } from "./sheet-in-hand.ts";
import { StandingSheet, type Stance } from "./standing-sheet.ts";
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
const NEARLY_SCROLLED = 0.5;
const CLEAR_OF_WINDOW = 160;
const LEAVING_OFFSCREEN_MARGIN = 20;

export interface StageView {
  readonly isStashOpen: boolean;
  readonly visibleStashRange: StashRange | undefined;
  readonly leavingUris: readonly DocumentUri[];
  readonly closeUp: { readonly uri: DocumentUri; readonly zoom: number } | undefined;
  readonly heldUri: DocumentUri | undefined;
  readonly isFromList: boolean;
  readonly dropping: DropTarget["kind"] | undefined;
  readonly aimedAt: PartOfWindow | undefined;
  readonly isShareCaught: boolean;
  readonly isPuttingAway: boolean;
  readonly isFileListInView: boolean;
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
    isShareCaught: false,
    isPuttingAway: false,
    isFileListInView: false,
  });
  private readonly options: StageOptions;
  private readonly standing = new Map<DocumentUri, StandingSheet>();
  private readonly frameListeners = new Set<() => void>();
  private window: Size = { width: 1_200, height: 800 };
  private arrangement: Arrangement = NOTHING_OPEN;
  private viewport: HTMLElement | undefined;
  private world: HTMLElement | undefined;
  private readonly opening = still();
  private fileList: HTMLElement | undefined;
  private isFileListWanted = false;
  private readonly fileListPart = still();
  private lastLayout:
    | { readonly count: number; readonly window: Size; readonly layout: StashLayout }
    | undefined;
  private scroll = 0;
  private scrolledBy = 0;
  private scrollGoal = 0;
  private closeUpUri: DocumentUri | undefined;
  private inFront: { readonly uri: DocumentUri; readonly lens: Lens } | undefined;
  private hand: SheetInHand | undefined;
  private arriving: { readonly uri: DocumentUri; readonly stance: Stance } | undefined;
  private readonly leaving = new Map<DocumentUri, Stance>();
  private comingFrom: number | undefined;
  private sharing: Sharing | undefined;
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

  attachFileList(element: HTMLElement): () => void {
    this.fileList = element;
    this.placeFileList();
    return () => {
      this.fileList = undefined;
    };
  }

  showFileList(isWanted: boolean, slides: boolean): void {
    if (this.isFileListWanted !== isWanted) {
      this.putBack();
    }
    this.isFileListWanted = isWanted;
    if (slides) {
      this.wake();
    } else {
      this.moveFileList(undefined);
    }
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

  closeStashNow(): void {
    this.putBack();
    if (this.isStashOpen) {
      this.options.onStashLeft();
    }
    this.followArrangement();
    if (!this.isStashOpen) {
      return;
    }
    this.isChanging = true;
    const nextRange = this.opening.value > 0 ? this.visibleStashRangeNow() : undefined;
    const leavingUris = [...this.leaving.keys()];
    this.view.patch({ isStashOpen: false, visibleStashRange: nextRange, leavingUris });
  }

  becomeShownTextNow(): void {
    for (const uri of this.arrangement.shown) {
      this.becomeTextNow(uri);
    }
  }

  showWindow(uri: DocumentUri): void {
    if (this.closeUpUri !== uri) {
      this.leaveCloseUp();
    }
    this.leaveStash();
    this.becomeShownTextNow();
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

  leaveCloseUpUnlessShownIn({ shown }: Arrangement): void {
    if (this.closeUpUri !== undefined && !shown.includes(this.closeUpUri)) {
      this.leaveCloseUp();
    }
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
    this.wake();
    return true;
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
    return { openness: this.opening.value, layout: this.layOutStashNow() };
  }

  private cardBox(layout: StashLayout, index: number): Box {
    const box = cardBoxAt(layout, index);
    return {
      ...box,
      top: box.top - this.scroll - (1 - this.opening.value) * this.window.height,
    };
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
    const zoom = this.zoomToLayOutAt(uri, frame);
    if (!standing || zoom === undefined || this.isPictureNow(uri)) {
      return;
    }
    const stanceGoal = this.goalFor(uri, frame);
    if (stanceGoal) {
      this.syncCompactStance(uri, standing, stanceGoal, frame);
      if (this.shouldSnapLayoutSize(standing, stanceGoal)) {
        standing.layOutAs(this.snapLayoutSize(standing.now!, stanceGoal));
      }
    }
    const needsDraw = standing.isPicture || !standing.isDrawnAs(zoom, false);
    if (needsDraw) {
      standing.laidOutZoom = zoom;
      standing.isPicture = false;
      standing.heightInPlace = stanceGoal?.height;
      standing.draw();
      this.options.showAsPicture(uri, false);
    }
  }

  private windowResized(): void {
    if (this.viewport) {
      this.putBack();
      this.followRoom();
      this.syncMountedSheets();
      this.wake();
    }
  }

  private measureRoom(): void {
    if (this.viewport) {
      this.window = { width: this.viewport.clientWidth, height: this.viewport.clientHeight };
    }
  }

  private followRoom(): void {
    const before = this.stancesInWindowNow();
    this.measureRoom();
    for (const [uri, after] of this.stancesInWindowNow()) {
      const standing = this.standing.get(uri);
      const goalBefore = before.get(uri);
      if (standing && goalBefore) {
        standing.carry(goalBefore, after);
        standing.draw();
      }
    }
    this.scrollTo(this.scrollGoal);
  }

  private stancesInWindowNow(): ReadonlyMap<DocumentUri, Stance> {
    const stances = new Map<DocumentUri, Stance>();
    if (this.isStashOpen || this.opening.value > 0) {
      return stances;
    }
    const frame = this.frame();
    for (const uri of frame.slots.keys()) {
      const goal = this.hand?.uri === uri ? undefined : this.goalFor(uri, frame);
      if (goal) {
        stances.set(uri, goal);
      }
    }
    return stances;
  }

  private moveFileList(seconds: number | undefined): boolean {
    const { fileListPart } = this;
    const goal = this.isFileListWanted ? 1 : 0;
    if (fileListPart.value === goal && fileListPart.speed === 0) {
      return false;
    }
    let isMoving = false;
    if (seconds === undefined) {
      Object.assign(fileListPart, still(goal));
    } else {
      isMoving = springTowards(fileListPart, goal, FILE_LIST_RATE, seconds, NEARLY_OPEN);
    }
    this.placeFileList();
    this.followRoom();
    return isMoving;
  }

  private placeFileList(): void {
    const { fileList, fileListPart } = this;
    if (fileList) {
      const hidden = Math.round((1 - fileListPart.value) * fileList.offsetWidth);
      fileList.style.marginLeft = hidden === 0 ? "" : `${-hidden}px`;
    }
    const isFileListInView = fileListPart.value > 0;
    if (this.view.get().isFileListInView !== isFileListInView) {
      this.view.patch({ isFileListInView });
    }
  }

  private changeRoom(change: () => void): void {
    const leftOf = (): number => this.viewport?.getBoundingClientRect().left ?? 0;
    const before = leftOf();
    this.options.renderNow(change);
    const moved = before - leftOf();
    for (const standing of this.standing.values()) {
      standing.moveBy(moved, 0);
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
    this.leaveCloseUpUnlessShownIn(arrangement);
    if (this.hand && !this.hand.isNew && !sheetAt(arrangement, this.hand.uri)) {
      this.putBack();
    }
    this.isChanging = true;
    this.comingFrom = undefined;
    for (const uri of before.shown) {
      if (shown.includes(uri) || this.isStashOpen) {
        continue;
      }
      if (sheetAt(arrangement, uri)) {
        this.startLeaving(uri);
      } else if (this.standing.get(uri)?.isReplacing) {
        this.comingFrom = this.standing.get(uri)?.now?.top;
      }
    }
    for (const uri of shown) {
      const standing = this.standing.get(uri);
      standing?.element.removeAttribute("data-away");
      this.arrived(uri);
    }
    this.view.patch({ isPuttingAway: this.leaving.size > 0 });
    this.syncMountedSheets();
  }

  private startLeaving(uri: DocumentUri): void {
    const standing = this.standing.get(uri);
    if (!standing?.now) {
      return;
    }
    const { now } = standing;
    const zoom = Math.min(1, this.layOutStashNow().card.width / (now.whole || PAGE_WIDTH));
    const left = now.left + (now.whole * (now.zoom - zoom)) / 2;
    const top = -now.height * zoom - CLEAR_OF_WINDOW;
    this.leaving.set(uri, { ...now, left, top, zoom, tilt: 0 });
    standing.layOutAs(now);
    standing.element.setAttribute("data-leaving", "");
  }

  private arrived(uri: DocumentUri): void {
    if (this.leaving.delete(uri)) {
      this.standing.get(uri)?.element.removeAttribute("data-leaving");
      this.view.patch({ isPuttingAway: this.leaving.size > 0 });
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
    const nextRange =
      isStashOpen || this.opening.value > 0 ? this.visibleStashRangeNow() : undefined;
    const leavingUris = [...this.leaving.keys()];
    this.options.renderNow(() =>
      this.view.patch({ isStashOpen, visibleStashRange: nextRange, leavingUris }),
    );
  }

  private isLarge(uri: DocumentUri): boolean {
    return (this.standing.get(uri)?.now?.zoom ?? 0) >= NEAR_ENOUGH_TO_TYPE;
  }

  private emptyHand(): void {
    const held = this.hand && this.standing.get(this.hand.uri);
    if (held) {
      held.isDropped = true;
    }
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
      this.moveFileList(isCalm ? undefined : seconds),
      this.scrollTowardsHand(seconds),
      this.moveStash(isCalm ? undefined : seconds),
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
    if (standing.isCompact) {
      standing.moveBy(0, -this.scrolledBy);
    }
    const isCompact = this.isCompactCard(uri, frame);
    if (standing.now === undefined) {
      standing.setCompact(isCompact);
      this.startSheet(uri, standing, goal, frame);
    } else if (standing.isCompact !== isCompact) {
      this.syncCompactStance(uri, standing, goal, frame);
    } else if (this.shouldSnapLayoutSize(standing, goal)) {
      standing.layOutAs(this.snapLayoutSize(standing.now, goal));
    }
    if (this.sharing || seconds === undefined) {
      standing.jumpTo(goal);
      standing.isInPlace = true;
      standing.isDropped = false;
      standing.isReplacing = false;
      return false;
    }
    const followsHand = this.hand?.uri === uri;
    const isMoving = followsHand
      ? standing.follow(goal, HAND_RATE, seconds)
      : standing.settle(goal, this.rateOf(uri, standing), seconds);
    standing.isInPlace = !isMoving;
    standing.isDropped &&= isMoving;
    standing.isReplacing &&= isMoving;
    return isMoving;
  }

  private rateOf(uri: DocumentUri, standing: StandingSheet): number {
    const isStashMoving = this.opening.value !== (this.isStashOpen ? 1 : 0);
    const isWithStash =
      this.leaving.has(uri) || standing.isReplacing || (isStashMoving && !standing.isDropped);
    return isWithStash ? STASH_RATE : SETTLING_RATE;
  }

  private moveStash(seconds: number | undefined): boolean {
    const { opening, scroll, scrollGoal } = this;
    const goal = this.isStashOpen ? 1 : 0;
    if (seconds === undefined) {
      Object.assign(opening, still(goal));
      this.scroll = scrollGoal;
      this.scrolledBy = 0;
      return false;
    }
    this.scroll = easeTowards(scroll, scrollGoal, easedPart(seconds), NEARLY_SCROLLED);
    this.scrolledBy = this.scroll - scroll;
    const isOpening = springTowards(opening, goal, STASH_RATE, seconds, NEARLY_OPEN);
    return isOpening || this.scroll !== scrollGoal;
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

  private startSheet(uri: DocumentUri, standing: StandingSheet, goal: Stance, frame: Frame): void {
    const isInStash = !frame.slots.has(uri) && this.arriving?.uri !== uri;
    standing.isReplacing = this.isReplacing(uri, frame);
    const downwards = this.opening.speed * this.window.height;
    standing.startAt(this.startOf(uri, goal, frame), isInStash ? downwards : 0);
  }

  private isReplacing(uri: DocumentUri, { slots }: Frame): boolean {
    const isIntoWindow = slots.has(uri) && this.arriving?.uri !== uri;
    return isIntoWindow && !this.isStashOpen && this.leaving.size > 0;
  }

  private startOf(uri: DocumentUri, goal: Stance, frame: Frame): Stance {
    const { arriving } = this;
    const { slots, order, layout } = frame;
    if (arriving?.uri === uri) {
      this.arriving = undefined;
      return arriving.stance;
    }
    if (this.isReplacing(uri, frame)) {
      return { ...goal, top: this.comingFrom ?? this.window.height };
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
    const zoom = this.zoomToLayOutAt(uri, frame);
    if (!goal || zoom === undefined) {
      return;
    }
    standing.setCompact(this.isCompactCard(uri, frame));
    standing.isPicture = this.isPictureNow(uri);
    if (!standing.isPicture) {
      this.options.showAsPicture(uri, false);
    }
    standing.laidOutZoom = zoom;
    this.startSheet(uri, standing, goal, frame);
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
      standing.layOutAs(this.convertStance(standing.now, goal, standing.isCompact, isCompact));
    }
    standing.setCompact(isCompact);
    const zoom = this.zoomToLayOutAt(uri, frame);
    if (zoom !== undefined) {
      standing.laidOutZoom = zoom;
    }
  }

  private shouldSnapLayoutSize(standing: StandingSheet, goal: Stance): boolean {
    const { now } = standing;
    return (
      !standing.isCompact &&
      now !== undefined &&
      goal.zoom === 1 &&
      now.zoom < 1 &&
      (now.whole !== goal.whole || now.paper !== goal.paper || now.notes !== goal.notes)
    );
  }

  private snapLayoutSize(now: Stance, goal: Stance): Stance {
    const targetPaper = goal.paper || PAGE_WIDTH;
    const visualPaper = now.paper * now.zoom;
    const zoom = Math.min(1, visualPaper / targetPaper);
    return {
      whole: goal.whole,
      paper: goal.paper,
      notes: goal.notes,
      left: now.left,
      top: now.top,
      height: (now.height * now.zoom) / zoom,
      zoom,
      tilt: now.tilt,
    };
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
        height: now.height / zoom,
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
      height: now.height * now.zoom,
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
      this.isStashOpen || this.opening.value > 0 ? this.visibleStashRangeNow() : undefined;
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
      return { ...filled, left: 0, top: 0, height: this.window.height, zoom: 1, tilt: 0 };
    }
    const slot = slots.get(uri);
    if (slot) {
      return this.stanceInWindow(slot, layout);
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
      top: top - this.scroll - above,
      height: layout.card.height,
      zoom: 1,
      tilt: 0,
    };
  }

  private stanceInWindow({ left, size, at }: PlaceInWindow, { parts }: StashLayout): Stance {
    if (!this.isStashOpen) {
      return {
        ...size,
        left,
        top: ROOM_ABOVE,
        height: heightOfSheet(this.window),
        zoom: 1,
        tilt: 0,
      };
    }
    const part = parts[at];
    const zoom = part.width / PAGE_WIDTH;
    return {
      ...withNotes(PAGE_WIDTH, false),
      left: part.left,
      top: part.top,
      height: part.height / zoom,
      zoom,
      tilt: 0,
    };
  }

  private sizeInHand(uri: DocumentUri): SheetSize {
    const { shown, share } = this.arrangement;
    const slots = slotsIn(this.window.width, { shown, share }, this.options.hasNotes);
    return slots.get(uri)?.size ?? withNotes(PAGE_WIDTH, this.options.hasNotes(uri));
  }

  private stanceInHand(hand: SheetInHand): Stance {
    const size = this.sizeInHand(hand.uri);
    const zoom = WIDTH_IN_HAND / size.whole;
    const { point, grabbedAt } = hand;
    return {
      ...size,
      left: point.x - grabbedAt.x * size.whole * zoom,
      top: point.y - Math.min(grabbedAt.y * HEIGHT_IN_HAND, HAND_HOLDS_AT),
      height: HEIGHT_IN_HAND / zoom,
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
        standing.now.top + standing.now.height * standing.now.zoom <= -LEAVING_OFFSCREEN_MARGIN;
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
      const zoom = this.zoomToLayOutAt(uri, frame);
      const isNear = isPicture || (standing.now?.zoom ?? 1) >= NEAR_ENOUGH_TO_TYPE;
      const isItsTurn = mayRedrawAll || (isNear && redrawn < SHEETS_REDRAWN_PER_FRAME);
      if (zoom !== undefined && isItsTurn && !standing.isDrawnAs(zoom, isPicture)) {
        redrawn++;
        standing.laidOutZoom = zoom;
        if (standing.isPicture !== isPicture) {
          standing.isPicture = false;
          becomeText.push(uri);
        }
      }
    }
    return becomeText;
  }

  private zoomToLayOutAt(uri: DocumentUri, { slots, order, layout }: Frame): number | undefined {
    if (this.hand?.uri === uri) {
      return WIDTH_IN_HAND / this.sizeInHand(uri).whole;
    }
    if (this.closeUpUri === uri) {
      return 1;
    }
    const slot = slots.get(uri);
    if (slot) {
      return this.isStashOpen ? layout.parts[slot.at].width / PAGE_WIDTH : 1;
    }
    const isLeaving = this.leaving.has(uri) && !this.isStashOpen;
    return order.includes(uri) && !isLeaving ? 1 : undefined;
  }
}

function roomOf(page: HTMLElement): Size {
  return { width: page.offsetWidth, height: page.offsetHeight };
}

function middleOf(page: HTMLElement): Point {
  return { x: page.offsetWidth / 2, y: page.offsetHeight / 2 };
}
