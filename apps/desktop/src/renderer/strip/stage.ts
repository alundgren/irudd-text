import type { DocumentUri } from "@irudd-text/core";
import { Store } from "../shared/store.ts";
import {
  SETTLING,
  SLIDING,
  frameSeconds,
  glideWithin,
  springTowards,
  still,
  type Moving,
} from "./motion.ts";
import {
  OUTLINE_DISTANCE_ZOOM,
  PAGE_WIDTH,
  ROOM_ABOVE,
  SMALLEST_ZOOM,
  TEXT_DISTANCE_ZOOM,
  cameraFor,
  cameraForNotes,
  cameraLimits,
  cameraShowing,
  chosenTextWidth,
  distanceAt,
  indexAtDrop,
  layOut,
  overviewZoom,
  pageScaleFor,
  readingSize,
  readingZoomLimits,
  restingSize,
  sheetHeight,
  type Distance,
  type PlacedSheet,
  type SheetContent,
  type Size,
  type StripLayout,
} from "./strip-layout.ts";
import {
  moveSheet,
  neighbourOf,
  setTextWidth,
  sheetAt,
  type Sheet,
  type StripState,
} from "./strip-model.ts";

const FURTHEST_SETTLE = 26;
const NEW_SHEET_RISE = 16;
const PUSH_TO_SWITCH = 150;
const SIDEWAYS_TO_TURN = 110;
const SWITCH_PAUSE_MS = 420;
const LARGEST_TILT_DEGREES = 1.4;
const TILT_PER_SPEED = 0.0011;
const CARRY_EDGE = 70;
const CARRY_EDGE_SPEED = 900;
const WIDEN_EDGE = 24;
const GLIDE_PER_NOTCH = 3.4;
const PULL_PAST_EDGE = 0.35;
const OUTLINE_ZOOM = (TEXT_DISTANCE_ZOOM + OUTLINE_DISTANCE_ZOOM) / 2 + 0.05;
const FAR_SCALE_STEPS = 8;

export interface StageView {
  readonly distance: Distance;
  readonly readingUri: DocumentUri | undefined;
  readonly heldUri: DocumentUri | undefined;
  readonly farScale: number;
  readonly window: Size;
}

export interface StageOptions {
  readonly strip: Store<StripState>;
  readonly contentOf: (sheet: Sheet) => SheetContent;
  readonly isCalm: () => boolean;
  readonly onCameraRested: () => void;
}

interface StandingSheet {
  readonly element: HTMLElement;
  readonly offset: Moving;
  readonly rise: Moving;
  readonly lift: Moving;
  placed: PlacedSheet | undefined;
}

interface CarriedSheet {
  readonly uri: DocumentUri;
  readonly grabbedAt: number;
  pointerX: number;
}

interface SheetBeingWidened {
  readonly uri: DocumentUri;
  readonly edgeWithoutText: number;
  pointerX: number;
  textWidth: number;
}

function farScaleAt(zoom: number): number {
  return Math.ceil(FAR_SCALE_STEPS / zoom) / FAR_SCALE_STEPS;
}

export class Stage {
  readonly view = new Store<StageView>({
    distance: "text",
    readingUri: undefined,
    heldUri: undefined,
    farScale: 1,
    window: { width: 1_200, height: 800 },
  });
  private readonly options: StageOptions;
  private readonly standing = new Map<DocumentUri, StandingSheet>();
  private readonly frameListeners = new Set<() => void>();
  private readonly camera = still();
  private readonly settle = still();
  private readonly bounce = still();
  private layout: StripLayout = { sheets: [], width: 0 };
  private laidOutStrip: StripState | undefined;
  private world: HTMLElement | undefined;
  private viewport: HTMLElement | undefined;
  private zoom = 1;
  private carried: CarriedSheet | undefined;
  private widened: SheetBeingWidened | undefined;
  private isHeld = false;
  private mayTilt = false;
  private push = 0;
  private sideways = 0;
  private pausedUntil = 0;
  private frameRequest: number | undefined;
  private lastFrameAt = 0;

  constructor(options: StageOptions) {
    this.options = options;
  }

  get currentZoom(): number {
    return this.zoom;
  }

  get isReading(): boolean {
    return this.view.get().readingUri !== undefined;
  }

  attach(viewport: HTMLElement, world: HTMLElement): () => void {
    this.viewport = viewport;
    this.world = world;
    const measure = (): void => {
      this.view.patch({ window: { width: viewport.clientWidth, height: viewport.clientHeight } });
      this.relayout();
      this.returnToActive();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    measure();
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
    this.standing.set(uri, {
      element,
      offset: still(),
      rise: still(),
      lift: still(),
      placed: undefined,
    });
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

  relayout(anchorUri: DocumentUri | "camera" = this.anchorUri() ?? "camera"): void {
    const strip = this.options.strip.get();
    const { window, readingUri } = this.view.get();
    const before = anchorUri === "camera" ? undefined : this.standing.get(anchorUri)?.placed;
    const contents = strip.sheets.map((sheet) => this.contentOf(sheet));
    this.layout = layOut(
      strip.sheets.map((sheet, index) =>
        sheet.uri === readingUri
          ? readingSize(contents[index]!, window, this.zoom)
          : restingSize(contents[index]!, window.width),
      ),
    );
    this.laidOutStrip = strip;
    const anchorIndex = strip.sheets.findIndex((sheet) => sheet.uri === anchorUri);
    const after = this.layout.sheets[anchorIndex];
    const shift = before && after ? after.left - before.left : 0;
    this.camera.value += shift;
    for (const [index, sheet] of strip.sheets.entries()) {
      const height = sheetHeight(window, this.zoom, contents[index]!.lineCount);
      this.placeSheet(sheet.uri, this.layout.sheets[index]!, height, shift);
    }
    this.applyAll();
    this.wake();
  }

  show(uri: DocumentUri): void {
    if (this.isReading) {
      this.read(uri);
      return;
    }
    this.relayoutIfStripChanged();
    const zoom = distanceAt(this.zoom) === "text" ? this.zoom : 1;
    this.travelTo(uri, zoom);
  }

  showUpClose(uri: DocumentUri): void {
    if (this.isReading) {
      this.read(uri);
    } else {
      this.travelTo(uri, 1);
    }
  }

  showNotesOf(uri: DocumentUri): void {
    this.showUpClose(uri);
    const placed = this.standing.get(uri)?.placed;
    if (placed) {
      const { width } = this.view.get().window;
      this.camera.value = cameraForNotes(placed, width, this.zoom);
      this.applyAll();
    }
  }

  read(uri: DocumentUri): void {
    const sheet = sheetAt(this.options.strip.get(), uri);
    if (!sheet) {
      return;
    }
    const { window, readingUri } = this.view.get();
    const limits = readingZoomLimits(this.options.contentOf(sheet), window);
    const keepsZoom = readingUri !== undefined && this.zoom > limits.start;
    this.push = 0;
    this.view.patch({ readingUri: uri });
    this.travelTo(uri, keepsZoom ? Math.min(this.zoom, limits.largest) : limits.start);
  }

  stopReading(): void {
    const { readingUri } = this.view.get();
    if (readingUri !== undefined) {
      this.view.patch({ readingUri: undefined });
      this.travelTo(readingUri, 1);
    }
  }

  readingViewChanged(): void {
    const { readingUri } = this.view.get();
    if (readingUri !== undefined) {
      this.zoom = 1;
      this.read(readingUri);
    }
  }

  lookFrom(distance: Distance): void {
    const uri = this.anchorUri();
    this.view.patch({ readingUri: undefined });
    if (uri === undefined) {
      return;
    }
    if (distance === "text") {
      this.travelTo(uri, 1);
      return;
    }
    const strip = this.options.strip.get();
    const { width } = this.view.get().window;
    const resting = layOut(strip.sheets.map((sheet) => restingSize(this.contentOf(sheet), width)));
    const zoom = distance === "outline" ? OUTLINE_ZOOM : overviewZoom(resting, width);
    this.travelTo(uri, zoom);
    this.keepCameraWithinLimits();
  }

  startAt(uri: DocumentUri | undefined, zoom: number): void {
    this.zoom = Math.max(SMALLEST_ZOOM, Math.min(1, zoom));
    this.relayout("camera");
    if (uri !== undefined) {
      this.travelTo(uri, this.zoom);
      this.settle.value = 0;
    }
    this.applyAll();
  }

  hold(): void {
    this.isHeld = true;
    this.camera.speed = 0;
    this.bounce.speed = 0;
  }

  dragDesk(dx: number, dy: number, seconds: number): void {
    const { smallest, largest } = this.limits();
    const isPastEdge = this.camera.value < smallest || this.camera.value > largest;
    const moved = (-dx / this.zoom) * (isPastEdge ? PULL_PAST_EDGE : 1);
    this.camera.value += moved;
    this.camera.speed = 0.65 * this.camera.speed + 0.35 * (moved / Math.max(0.001, seconds));
    this.bounce.value += dy * 0.12;
    this.applyAll();
  }

  letGo(isThrown: boolean): void {
    this.isHeld = false;
    if (!isThrown) {
      this.camera.speed = 0;
    }
    if (this.isReading) {
      this.finishReadingDrag();
    }
    this.wake();
  }

  scrollSideways(distance: number, atMs: number, isWheelStep: boolean): void {
    if (this.isReading) {
      this.turnSideways(distance, atMs);
      return;
    }
    if (isWheelStep && !this.options.isCalm()) {
      this.camera.speed += (distance / this.zoom) * GLIDE_PER_NOTCH;
      this.wake();
      return;
    }
    const { smallest, largest } = this.limits();
    this.camera.speed = 0;
    this.camera.value = Math.max(
      smallest,
      Math.min(largest, this.camera.value + distance / this.zoom),
    );
    this.applyAll();
    this.wake();
  }

  zoomBy(factor: number, clientX: number, atMs: number): void {
    if (atMs < this.pausedUntil) {
      return;
    }
    if (this.isReading) {
      this.zoomWhileReading(factor, atMs);
      return;
    }
    const wanted = this.zoom * factor;
    if (wanted >= 1 && factor > 1) {
      this.push += Math.log(factor) * 300;
      this.zoomAround(1, clientX);
      const uri = this.sheetNear(this.toWorldX(clientX));
      if (this.push > PUSH_TO_SWITCH && uri !== undefined) {
        this.pausedUntil = atMs + SWITCH_PAUSE_MS;
        this.read(uri);
      }
      return;
    }
    this.push = 0;
    this.zoomAround(Math.max(SMALLEST_ZOOM, wanted), clientX);
  }

  zoomInReading(factor: number): boolean {
    const { readingUri, window } = this.view.get();
    const sheet = sheetAt(this.options.strip.get(), readingUri);
    if (!sheet) {
      return false;
    }
    const { start, largest } = readingZoomLimits(this.options.contentOf(sheet), window);
    if (factor < 1 && this.zoom <= start) {
      return false;
    }
    this.travelTo(sheet.uri, Math.max(start, Math.min(largest, this.zoom * factor)));
    this.settle.value = 0;
    return true;
  }

  liftSheet(uri: DocumentUri, clientX: number): void {
    const placed = this.standing.get(uri)?.placed;
    if (!placed) {
      return;
    }
    this.mayTilt = true;
    if (this.isReading) {
      this.stopReading();
    }
    const left = this.standing.get(uri)?.placed?.left ?? placed.left;
    const width = this.standing.get(uri)?.placed?.width ?? placed.width;
    const grabbedAt = Math.max(0, Math.min(width, this.toWorldX(clientX) - left));
    this.carried = { uri, grabbedAt, pointerX: clientX };
    this.view.patch({ heldUri: uri });
    this.wake();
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
    this.options.onCameraRested();
    this.wake();
  }

  startWidening(uri: DocumentUri, clientX: number): void {
    const placed = this.standing.get(uri)?.placed;
    const sheet = sheetAt(this.options.strip.get(), uri);
    if (!placed || !sheet || this.isReading) {
      return;
    }
    const { window } = this.view.get();
    const content = this.contentOf(sheet);
    const pageWidth =
      content.view === "both" ? PAGE_WIDTH * pageScaleFor(content, window.width) : 0;
    const textWidth = placed.width - pageWidth;
    this.hold();
    this.widened = {
      uri,
      edgeWithoutText: this.toWorldX(clientX) - textWidth,
      pointerX: clientX,
      textWidth,
    };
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
    this.isHeld = false;
    if (widened) {
      this.setTextWidth(widened.uri, widened.textWidth);
    }
  }

  setTextWidth(uri: DocumentUri, textWidth: number): void {
    const { strip } = this.options;
    strip.set(setTextWidth(strip.get(), uri, chosenTextWidth(textWidth)));
    this.relayout("camera");
  }

  toWorldX(clientX: number): number {
    const left = this.viewport?.getBoundingClientRect().left ?? 0;
    const { window } = this.view.get();
    return (clientX - left - window.width / 2) / this.zoom + this.camera.value;
  }

  visiblePartOf(uri: DocumentUri): { readonly from: number; readonly to: number } {
    const placed = this.standing.get(uri)?.placed;
    if (!placed) {
      return { from: 0, to: 0 };
    }
    const half = this.view.get().window.width / 2 / this.zoom;
    const partAt = (x: number): number =>
      Math.max(0, Math.min(1, (x - placed.left) / placed.width));
    return { from: partAt(this.camera.value - half), to: partAt(this.camera.value + half) };
  }

  private contentOf(sheet: Sheet): SheetContent {
    const content = this.options.contentOf(sheet);
    return this.widened?.uri === sheet.uri
      ? { ...content, textWidth: this.widened.textWidth }
      : content;
  }

  private followWideningPointer(): void {
    if (this.widened) {
      const { pointerX, edgeWithoutText } = this.widened;
      this.widened.textWidth = chosenTextWidth(this.toWorldX(pointerX) - edgeWithoutText);
      this.relayout("camera");
    }
  }

  private widenPastWindow(seconds: number): boolean {
    const bounds = this.viewport?.getBoundingClientRect();
    if (!this.widened || !bounds || bounds.right - this.widened.pointerX >= WIDEN_EDGE) {
      return false;
    }
    this.camera.value += (CARRY_EDGE_SPEED * seconds) / this.zoom;
    this.followWideningPointer();
    return true;
  }

  private anchorUri(): DocumentUri | undefined {
    const { activeUri, sheets } = this.options.strip.get();
    return activeUri ?? sheets[0]?.uri;
  }

  private limits(): { readonly smallest: number; readonly largest: number } {
    return cameraLimits(this.layout, this.view.get().window.width, this.zoom);
  }

  private relayoutIfStripChanged(): void {
    if (this.laidOutStrip !== this.options.strip.get()) {
      this.relayout();
    }
  }

  private returnToActive(): void {
    const { readingUri } = this.view.get();
    if (readingUri !== undefined) {
      this.read(readingUri);
      this.settle.value = 0;
      return;
    }
    const uri = this.sheetNear(this.camera.value);
    if (uri !== undefined && this.view.get().distance === "text") {
      this.travelTo(uri, this.zoom);
      this.settle.value = 0;
    }
    this.keepCameraWithinLimits();
  }

  private keepCameraWithinLimits(): void {
    const { smallest, largest } = this.limits();
    this.camera.value = Math.max(smallest, Math.min(largest, this.camera.value));
    this.applyAll();
  }

  private travelTo(uri: DocumentUri, zoom: number): void {
    this.mayTilt = false;
    const before = this.camera.value;
    const zoomBefore = this.zoom;
    this.zoom = zoom;
    this.relayout(uri);
    const placed = this.standing.get(uri)?.placed;
    if (!placed) {
      return;
    }
    this.camera.speed = 0;
    const { width } = this.view.get().window;
    this.camera.value = this.isReading
      ? cameraFor(placed, width, zoom)
      : cameraShowing(this.layout, placed, width, zoom);
    const wentAcross = (this.camera.value - before) * zoom;
    this.settle.value =
      zoomBefore === zoom ? Math.max(-FURTHEST_SETTLE, Math.min(FURTHEST_SETTLE, wentAcross)) : 0;
    this.settle.speed = 0;
    this.applyAll();
    this.wake();
  }

  private placeSheet(uri: DocumentUri, placed: PlacedSheet, height: number, shift: number): void {
    const standing = this.standing.get(uri);
    if (!standing) {
      return;
    }
    if (standing.placed === undefined) {
      standing.rise.value = NEW_SHEET_RISE;
    } else if (this.carried?.uri !== uri && !this.widened && !this.isReading) {
      const moved = standing.placed.left + shift - placed.left;
      const furthest = this.carried ? Infinity : FURTHEST_SETTLE / this.zoom;
      standing.offset.value += Math.max(-furthest, Math.min(furthest, moved));
    }
    standing.placed = placed;
    const sheet = sheetAt(this.options.strip.get(), uri);
    const pageScale = sheet ? pageScaleFor(this.contentOf(sheet), this.view.get().window.width) : 1;
    standing.element.style.setProperty("--page-scale", String(pageScale));
    standing.element.style.width = `${placed.width}px`;
    standing.element.style.height = `${height}px`;
    standing.element.style.setProperty("--notes-width", `${placed.notesWidth}px`);
  }

  private placeCarriedSheet(): void {
    const carried = this.carried;
    const standing = carried && this.standing.get(carried.uri);
    if (!carried || !standing?.placed) {
      return;
    }
    const left = this.toWorldX(carried.pointerX) - carried.grabbedAt;
    const strip = this.options.strip.get();
    const index = strip.sheets.findIndex((sheet) => sheet.uri === carried.uri);
    const target = indexAtDrop(this.layout, index, left + standing.placed.width / 2);
    if (target !== index) {
      this.options.strip.set(moveSheet(strip, carried.uri, target));
      this.relayout("camera");
    }
    standing.offset.value = left - standing.placed.left;
  }

  private carryTowardsEdge(seconds: number): void {
    const carried = this.carried;
    const bounds = this.viewport?.getBoundingClientRect();
    if (!carried || !bounds) {
      return;
    }
    const fromLeft = carried.pointerX - bounds.left;
    const fromRight = bounds.right - carried.pointerX;
    const direction = fromLeft < CARRY_EDGE ? -1 : fromRight < CARRY_EDGE ? 1 : 0;
    if (direction !== 0) {
      this.camera.value += (direction * CARRY_EDGE_SPEED * seconds) / this.zoom;
      const { smallest, largest } = this.limits();
      this.camera.value = Math.max(smallest, Math.min(largest, this.camera.value));
    }
    this.placeCarriedSheet();
  }

  private zoomAround(zoom: number, clientX: number): void {
    const worldX = this.toWorldX(clientX);
    const screenX = (worldX - this.camera.value) * this.zoom;
    const uri = this.sheetNear(worldX);
    const placed = uri === undefined ? undefined : this.standing.get(uri)?.placed;
    this.zoom = zoom;
    this.camera.speed = 0;
    this.relayout("camera");
    const moved = uri === undefined ? undefined : this.standing.get(uri)?.placed;
    const pointAfter = placed && moved ? worldX + moved.left - placed.left : worldX;
    this.camera.value = pointAfter - screenX / zoom;
    this.applyAll();
    this.options.onCameraRested();
    this.wake();
  }

  private zoomWhileReading(factor: number, atMs: number): void {
    const { readingUri, window } = this.view.get();
    const sheet = sheetAt(this.options.strip.get(), readingUri);
    if (!sheet) {
      return;
    }
    const { start, largest } = readingZoomLimits(this.options.contentOf(sheet), window);
    const wanted = this.zoom * factor;
    if (wanted < start) {
      this.push -= Math.log(factor) * 300;
      this.travelTo(sheet.uri, start);
      this.settle.value = 0;
      if (this.push > PUSH_TO_SWITCH) {
        this.push = 0;
        this.pausedUntil = atMs + SWITCH_PAUSE_MS;
        this.stopReading();
      }
      return;
    }
    this.push = 0;
    this.travelTo(sheet.uri, Math.min(largest, wanted));
    this.settle.value = 0;
  }

  private turnSideways(distance: number, atMs: number): void {
    if (atMs < this.pausedUntil) {
      this.pausedUntil = Math.max(this.pausedUntil, atMs + 120);
      return;
    }
    this.sideways += distance;
    if (Math.abs(this.sideways) > SIDEWAYS_TO_TURN) {
      this.turnPage(this.sideways > 0 ? 1 : -1);
      this.sideways = 0;
      this.pausedUntil = atMs + SWITCH_PAUSE_MS;
    }
  }

  private finishReadingDrag(): void {
    const { readingUri, window } = this.view.get();
    const placed = readingUri === undefined ? undefined : this.standing.get(readingUri)?.placed;
    if (readingUri === undefined || !placed) {
      return;
    }
    const pulled = (this.camera.value - cameraFor(placed, window.width, this.zoom)) * this.zoom;
    this.camera.speed = 0;
    if (Math.abs(pulled) > SIDEWAYS_TO_TURN && this.turnPage(pulled > 0 ? 1 : -1)) {
      return;
    }
    this.travelTo(readingUri, this.zoom);
  }

  private turnPage(step: 1 | -1): boolean {
    const next = neighbourOf(this.options.strip.get(), this.view.get().readingUri, step);
    if (next === undefined) {
      return false;
    }
    this.read(next);
    return true;
  }

  private sheetNear(worldX: number): DocumentUri | undefined {
    const strip = this.options.strip.get();
    let nearest: { readonly uri: DocumentUri; readonly distance: number } | undefined;
    for (const [index, sheet] of strip.sheets.entries()) {
      const placed = this.layout.sheets[index];
      const distance = placed ? Math.abs(placed.left + placed.width / 2 - worldX) : Infinity;
      if (!nearest || distance < nearest.distance) {
        nearest = { uri: sheet.uri, distance };
      }
    }
    return nearest?.uri;
  }

  private runFrame(now: number): void {
    this.frameRequest = undefined;
    const seconds = frameSeconds(now - this.lastFrameAt);
    const isMoving = this.options.isCalm() ? this.landEverything() : this.moveEverything(seconds);
    this.applyAll();
    if (isMoving || this.carried) {
      this.lastFrameAt = now;
      this.frameRequest ??= requestAnimationFrame((next) => this.runFrame(next));
    } else {
      this.options.onCameraRested();
    }
  }

  private landEverything(): boolean {
    for (const standing of this.standing.values()) {
      Object.assign(standing.offset, still());
      Object.assign(standing.rise, still());
      Object.assign(standing.lift, still());
    }
    Object.assign(this.settle, still());
    Object.assign(this.bounce, still());
    this.camera.speed = 0;
    if (!this.isHeld && !this.isReading) {
      this.keepCameraWithinLimits();
    }
    this.placeCarriedSheet();
    return false;
  }

  private moveEverything(seconds: number): boolean {
    this.carryTowardsEdge(seconds);
    const results = [
      this.widenPastWindow(seconds),
      springTowards(this.settle, 0, SETTLING, seconds),
      !this.isHeld && springTowards(this.bounce, 0, SLIDING, seconds),
      !this.isHeld && !this.isReading && glideWithin(this.camera, this.limits(), seconds),
    ];
    for (const [uri, standing] of this.standing) {
      const isCarried = this.carried?.uri === uri;
      results.push(
        !isCarried && springTowards(standing.offset, 0, SLIDING, seconds),
        springTowards(standing.rise, 0, SETTLING, seconds),
        springTowards(standing.lift, isCarried ? 100 : 0, SLIDING, seconds),
      );
    }
    return results.includes(true);
  }

  private applyAll(): void {
    if (!this.world) {
      return;
    }
    const { window, distance, farScale } = this.view.get();
    const x = window.width / 2 - this.camera.value * this.zoom + this.settle.value;
    const y = ROOM_ABOVE + this.bounce.value;
    this.world.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) scale(${this.zoom})`;
    for (const [uri, standing] of this.standing) {
      this.applySheet(standing, this.carried?.uri === uri);
    }
    this.world.style.setProperty("--zoom", String(this.zoom));
    const nextDistance = distanceAt(this.zoom);
    const nextFarScale = nextDistance === "text" ? 1 : farScaleAt(this.zoom);
    if (nextDistance !== distance || nextFarScale !== farScale) {
      this.view.patch({ distance: nextDistance, farScale: nextFarScale });
    }
    for (const listener of this.frameListeners) {
      listener();
    }
  }

  private applySheet(standing: StandingSheet, isCarried: boolean): void {
    const { placed, element, offset, rise, lift } = standing;
    if (!placed) {
      return;
    }
    const raised = lift.value / 100;
    const tilt = Math.max(
      -LARGEST_TILT_DEGREES,
      Math.min(LARGEST_TILT_DEGREES, offset.speed * TILT_PER_SPEED),
    );
    const left = placed.left + offset.value;
    const up = (rise.value - raised * 10) / this.zoom;
    element.style.zIndex = lift.value > 1 ? "3" : "";
    element.style.transform = `translate(${left}px, ${up}px) rotate(${isCarried || !this.mayTilt ? 0 : tilt}deg) scale(${1 + raised * 0.012})`;
  }
}
