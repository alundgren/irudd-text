import type {
  AgentPresence,
  Anchor,
  AuthorityEvent,
  DrawerPage,
  FinderPage,
  FolderFiles,
  PersistedFolderRecord,
  PlaceInFileList,
  Point,
  Scene,
  SheetView,
  Strip,
  WindowOutcome,
  WindowRequest,
  WindowSettings,
} from "@irudd-text/authority";
import {
  followFile,
  followText,
  isInFolder,
  moveScene,
  sceneTouches,
  stripAfterMove,
  uriAfterMove,
  type ChangeSet,
  type DocumentUri,
  type FileMove,
} from "@irudd-text/core";
import { flushSync } from "react-dom";
import type { DesktopBridge } from "../../ipc.contract.ts";
import { FolderTree } from "../files/folder-tree.ts";
import { fileNameOf, firstViewOf, hasNoText, uriInFolder } from "../shared/file-names.ts";
import { withinFilesWidth } from "../files/files-width.ts";
import { FindInSheet } from "../find/find-in-sheet.ts";
import { Glass, markAnswered, sheetOfAnswer, type Tool } from "../glass/glass.ts";
import { boxAround } from "../glass/mark-geometry.ts";
import { AT_HOME } from "../glass/message-place.ts";
import { Panes } from "../glass/panes.ts";
import { DesktopSession } from "../session/desktop-session.ts";
import type { FileStatus, JumpTarget } from "../session/open-file.ts";
import { TextSurfaces } from "../session/text-surfaces.ts";
import { Store } from "../shared/store.ts";
import { Pinch } from "../strip/pinch.ts";
import type { HandPoint } from "../strip/sheet-in-hand.ts";
import { Stage, type NewSize } from "../strip/stage.ts";
import type { SheetContent } from "../strip/strip-layout.ts";
import {
  EMPTY_STRIP,
  activate,
  addSheet,
  arrange,
  arrangedLike,
  closeSheet,
  keep,
  pickSheets,
  setShare,
  setView,
  setWidth,
  sheetAt,
  showLoose,
  stepSheet,
  type DropTarget,
  type Sheet,
  type StripState,
} from "../strip/strip-model.ts";
import { areasOfMarks } from "./mark-areas.ts";

const SAVE_STRIP_AFTER_MS = 400;
const MOST_STEPS_BACK = 50;
const EVEN_SHARE = 0.5;
const FIRST_SETTINGS: WindowSettings = { textSize: 14, calmMotion: false, filesOpen: true };

export const SMALLEST_TEXT = 10;
export const LARGEST_TEXT = 24;

export type WindowRequestRunner = (
  desk: DeskWindow,
  request: WindowRequest,
) => Promise<WindowOutcome>;

export interface Naming {
  readonly kind: "file" | "folder" | "rename";
  readonly path: string;
}

export interface DeskState {
  readonly isReady: boolean;
  readonly folder: PersistedFolderRecord | undefined;
  readonly recentFolders: readonly PersistedFolderRecord[];
  readonly folderFiles: FolderFiles | undefined;
  readonly settings: WindowSettings;
  readonly presence: AgentPresence;
  readonly scenes: readonly Scene[];
  readonly shownScene: Scene | undefined;
  readonly placeToShow: PlaceInFileList | undefined;
  readonly drawerPage: DrawerPage | undefined;
  readonly finderPage: FinderPage | undefined;
  readonly closingUri: DocumentUri | undefined;
  readonly naming: Naming | undefined;
  readonly linkToConfirm: string | undefined;
  readonly openReplyId: string | undefined;
  readonly problem: string | undefined;
  readonly authorityLost: boolean;
}

interface EarlierArrangement {
  readonly strip: StripState;
  readonly movedUri: DocumentUri;
}

export class DeskWindow {
  readonly bridge: DesktopBridge;
  readonly state = new Store<DeskState>({
    isReady: false,
    folder: undefined,
    recentFolders: [],
    folderFiles: undefined,
    settings: FIRST_SETTINGS,
    presence: { agents: [] },
    scenes: [],
    shownScene: undefined,
    placeToShow: undefined,
    drawerPage: undefined,
    finderPage: undefined,
    closingUri: undefined,
    naming: undefined,
    linkToConfirm: undefined,
    openReplyId: undefined,
    problem: undefined,
    authorityLost: false,
  });
  readonly strip = new Store<StripState>(EMPTY_STRIP);
  readonly fileStatus = new Store<ReadonlyMap<DocumentUri, FileStatus>>(new Map());
  readonly messagePlace = new Store<Point>(AT_HOME);
  readonly panes = new Panes();
  readonly surfaces: TextSurfaces;
  readonly glass: Glass;
  readonly stage: Stage;
  readonly session: DesktopSession;
  readonly find: FindInSheet;
  readonly tree: FolderTree;
  private readonly runRequest: WindowRequestRunner;
  private readonly started = Promise.withResolvers<void>();
  private lastShown: Promise<void> = Promise.resolve();
  private ownStrip: StripState | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private isSwitchingFolder = false;
  private lastFolderSwitch: Promise<void> = Promise.resolve();
  private wantedFolderId: string | undefined;
  private restoresUnderWay = 0;
  private askedWhileRestoring:
    | { readonly uri: DocumentUri; readonly target: JumpTarget }
    | undefined;
  private closeOnceSaved: { readonly uri: DocumentUri; readonly finish: () => void } | undefined;
  private earlier: readonly EarlierArrangement[] = [];
  private readonly pinching = new Pinch();
  private readonly scrolledTo = new Map<DocumentUri, ReadonlyMap<string, number>>();

  constructor(bridge: DesktopBridge, runRequest: WindowRequestRunner) {
    this.bridge = bridge;
    this.runRequest = runRequest;
    this.surfaces = new TextSurfaces({
      textSize: FIRST_SETTINGS.textSize,
      onTextChange: (uri, change) => {
        this.glass.textChanged(uri, change);
        this.find.textChanged(uri);
        this.scenesFollow(uri, change);
        this.lastTextChange.set({ uri });
      },
    });
    this.stage = new Stage({
      strip: this.strip,
      contentOf: (sheet) => this.contentOf(sheet),
      scrollerAt: (clientX, clientY) => this.panes.containing(clientX, clientY),
      showAsPicture: (uri, isPicture) => this.showAsPicture(uri, isPicture),
      isCalm: () => this.state.get().settings.calmMotion,
      pageAt: (uri) => this.panes.at(uri, "page")?.element,
      onPageMoved: this.panes.moved,
      renderNow: (change) => flushSync(change),
      onDropped: (uri, target) => this.arrangeSheet(uri, target),
      onResized: (uri, size) => this.resizeSheet(uri, size),
    });
    this.glass = new Glass({
      bridge,
      folderId: () => this.state.get().folder?.folderId ?? null,
      onMarked: (uri) => this.keepSheet(uri),
      onMarksChanged: () => this.saveStripSoon(),
      areasToPicture: (uris) => areasOfMarks(this.panes, uris),
      reportProblem: this.reportProblem,
    });
    this.find = new FindInSheet(this.surfaces);
    this.tree = new FolderTree(bridge);
    this.session = new DesktopSession({
      bridge,
      mountSurface: this.surfaces.mount,
      onAuthorityLost: () => this.state.patch({ authorityLost: true }),
      onFileStatusChange: (status) => this.fileStatusChanged(status),
      onFileProblem: this.reportProblem,
      onShowAsked: (uri, target) => this.showWhenRestored(uri, target),
      onFileShown: (uri, target) => this.fileShown(uri, target),
      onFileSaved: (uri, isDirty) => this.fileSaved(uri, isDirty),
      onFileClosed: (uri) => this.fileClosed(uri),
      onOtherEvent: (event) => this.handleEvent(event),
    });
    this.strip.subscribe(() => queueMicrotask(() => void this.saveStripNow()));
  }

  readonly lastTextChange = new Store<{ readonly uri: DocumentUri | undefined }>({
    uri: undefined,
  });

  readonly reportProblem = (problem: string): void => {
    this.state.patch({ problem });
  };

  async start(): Promise<void> {
    this.restoresUnderWay++;
    const desk = await this.bridge.loadDesk({});
    const folder = desk.folder ?? undefined;
    const settings = desk.settings ?? FIRST_SETTINGS;
    if (!desk.settings) {
      void this.bridge.saveSettings(settings).catch(() => undefined);
    }
    this.surfaces.setTextSize(settings.textSize);
    this.state.patch({
      settings,
      folder,
      recentFolders: desk.recentFolders,
      scenes: desk.scenes,
      presence: desk.presence,
    });
    this.tree.openFolder(folder);
    this.glass.load(desk.strip?.drafts ?? [], desk.questions);
    const { activeUri, buffers } = await this.bridge.getEditorState({});
    const unnamed = buffers
      .map((buffer) => buffer.uri)
      .filter((uri) => uri.startsWith("untitled:"));
    await this.restoreStrip(desk.strip, activeUri, unnamed);
    this.state.patch({ isReady: true });
    this.restored();
    this.started.resolve();
  }

  openPath(path: string, target: JumpTarget = {}): Promise<void> {
    return this.attempt(async () => {
      await this.bridge.openFile({ path, ...target });
    });
  }

  openInFolder(relativePath: string): Promise<void> {
    const { folder } = this.state.get();
    return folder ? this.openUri(uriInFolder(folder.rootUri, relativePath)) : Promise.resolve();
  }

  openUri(uri: DocumentUri, target: JumpTarget = {}): Promise<void> {
    if (hasNoText(uri)) {
      this.showPicture(uri);
      return Promise.resolve();
    }
    if (this.session.fileAt(uri) || uri.startsWith("untitled:")) {
      return this.session.mountBuffer(uri, target);
    }
    return this.openPath(uri, target);
  }

  private showPicture(uri: DocumentUri): void {
    this.showSheet(uri, "preview");
    this.session.makeActive(undefined);
  }

  openFileDialog(): Promise<void> {
    return this.attempt(() => this.bridge.openFileDialog());
  }

  createFile(): Promise<void> {
    return this.attempt(() => this.bridge.createUntitled({}));
  }

  async giveName({ kind, path }: Naming, name: string): Promise<void> {
    if (kind === "file") {
      await this.bridge.createFile({ folderPath: path, name });
    } else if (kind === "folder") {
      await this.bridge.createFolder({ folderPath: path, name });
    } else {
      await this.bridge.renameEntry({ path, name });
    }
    this.state.patch({ naming: undefined });
  }

  deleteEntry(path: string): void {
    void this.attempt(() => this.bridge.deleteEntry({ path }));
  }

  toggleDrawer(): void {
    const isOpen = this.state.get().drawerPage !== undefined;
    this.state.patch({ drawerPage: isOpen ? undefined : "agent" });
  }

  copyText(text: string): void {
    void this.attempt(() => navigator.clipboard.writeText(text));
  }

  async openFolderDialog(): Promise<void> {
    await this.attempt(() => this.bridge.openFolderDialog());
    await this.lastFolderSwitch;
  }

  async openFolder(folder: PersistedFolderRecord): Promise<void> {
    await this.attempt(() => this.bridge.openFolder({ path: folder.rootPath }));
    await this.lastFolderSwitch;
  }

  async listFolderFiles(): Promise<void> {
    const { folder } = this.state.get();
    if (folder) {
      const folderFiles = await this.bridge.listFolderFiles({ path: folder.rootPath });
      if (this.state.get().folder?.folderId === folder.folderId) {
        this.state.patch({ folderFiles });
      }
    }
  }

  goTo(uri: DocumentUri): void {
    this.activateSheet(uri);
    this.stage.show(uri);
  }

  activateSheet(uri: DocumentUri): void {
    this.strip.set(activate(this.strip.get(), uri));
    this.session.makeActive(uri);
  }

  showText(uri: DocumentUri): boolean {
    const sheet = sheetAt(this.strip.get(), uri);
    if (!sheet || !this.surfaces.at(uri)) {
      return false;
    }
    this.stage.leaveCloseUp();
    if (sheet.view === "preview") {
      this.changeView(uri, "text");
    } else if (this.stage.isOverview) {
      this.stage.show(uri);
    }
    return true;
  }

  focusText(uri: DocumentUri): void {
    this.surfaces.at(uri)?.surface.focus();
  }

  keepSheet(uri: DocumentUri): void {
    this.strip.set(keep(this.strip.get(), uri));
  }

  moveSheetBy(uri: DocumentUri, step: 1 | -1): void {
    this.rearrange(uri, stepSheet(this.strip.get(), uri, step));
    this.stage.relayout();
    if (!this.stage.isOverview) {
      this.stage.show(uri);
    }
  }

  chooseTool(tool: Tool): void {
    if (tool !== "cursor") {
      this.leaveOverview();
    }
    this.glass.choose(tool);
  }

  showOverview(): void {
    this.stopTyping();
    this.glass.choose("cursor");
    this.stage.showOverview();
  }

  leaveOverview(): void {
    if (this.stage.isOverview) {
      this.stage.leaveOverview();
      this.focusActiveText();
    }
  }

  pinch(pixels: number, atMs: number, uri: DocumentUri | undefined): void {
    const direction = this.pinching.turn(pixels, atMs);
    if (this.stage.view.get().heldUri !== undefined) {
      return;
    }
    if (direction === "out") {
      this.showOverview();
    } else if (direction === "in" && this.stage.isOverview) {
      if (uri === undefined) {
        this.leaveOverview();
      } else {
        this.goTo(uri);
        this.focusText(uri);
      }
    }
  }

  pickUp(
    uri: DocumentUri,
    point: HandPoint,
    grabbedAt: { readonly x: number; readonly y: number },
  ): void {
    this.stopTyping();
    this.stage.pickUp(uri, point, grabbedAt);
    this.activateSheet(uri);
  }

  drop(): void {
    this.stage.drop();
    if (!this.stage.isOverview) {
      this.focusActiveText();
    }
  }

  async undoArranging(): Promise<void> {
    const last = this.earlier.at(-1);
    if (!last) {
      return;
    }
    this.earlier = this.earlier.slice(0, -1);
    const { strip: before, movedUri } = last;
    const lost = sheetAt(before, movedUri);
    const isGone = sheetAt(this.strip.get(), movedUri) === undefined;
    if (lost && isGone && (await this.canOpen(movedUri))) {
      const { sheets, activeUri } = this.strip.get();
      const back = { ...lost, shareWithNext: undefined };
      this.strip.set({ sheets: [...sheets, back], activeUri: activeUri ?? movedUri });
    } else if (!lost && !isGone && !this.fileStatus.get().get(movedUri)?.dirty) {
      this.requestClose(movedUri);
    }
    flushSync(() => this.strip.set(arrangedLike(this.strip.get(), before)));
    await this.loadShownFiles();
  }

  changeView(uri: DocumentUri, view: SheetView): void {
    this.stage.leaveCloseUp();
    flushSync(() => this.strip.set(setView(this.strip.get(), uri, view)));
    this.stage.show(uri);
  }

  requestClose(uri: DocumentUri | undefined = this.strip.get().activeUri): void {
    if (uri === undefined) {
      return;
    }
    if (this.fileStatus.get().get(uri)?.dirty) {
      this.goTo(uri);
      this.state.patch({ closingUri: uri });
      return;
    }
    this.removeSheet(uri);
    if (uri.startsWith("untitled:")) {
      void this.attempt(() => this.bridge.closeBuffer({ uri }));
    } else if (!hasNoText(uri)) {
      void this.bridge.leaveBuffer({ uri }).catch(() => undefined);
    }
  }

  stayOpen(): void {
    this.state.patch({ closingUri: undefined });
  }

  async saveAndClose(uri: DocumentUri): Promise<void> {
    this.state.patch({ closingUri: undefined });
    const { promise, resolve } = Promise.withResolvers<void>();
    this.closeOnceSaved = { uri, finish: resolve };
    if ((await this.session.fileAt(uri)?.save()) === undefined) {
      this.closeOnceSaved = undefined;
      return;
    }
    await promise;
  }

  private fileSaved(uri: DocumentUri, isDirty: boolean): void {
    if (this.closeOnceSaved?.uri !== uri) {
      return;
    }
    const { finish } = this.closeOnceSaved;
    this.closeOnceSaved = undefined;
    if (!isDirty) {
      this.requestClose(uri);
    }
    finish();
  }

  throwAway(uri: DocumentUri): Promise<void> {
    this.state.patch({ closingUri: undefined });
    this.removeSheet(uri);
    return this.attempt(() => this.bridge.closeBuffer({ uri }));
  }

  async save(uri: DocumentUri | undefined = this.strip.get().activeUri): Promise<void> {
    if (uri !== undefined) {
      await this.session.fileAt(uri)?.save();
    }
  }

  changeSettings(change: Partial<WindowSettings>): void {
    const wanted = { ...this.state.get().settings, ...change };
    const textSize = Math.max(SMALLEST_TEXT, Math.min(LARGEST_TEXT, wanted.textSize));
    const filesWidth = wanted.filesWidth && withinFilesWidth(wanted.filesWidth);
    const settings = { ...wanted, textSize, filesWidth };
    this.state.patch({ settings });
    if (change.textSize !== undefined) {
      this.surfaces.setTextSize(textSize);
      this.stage.relayout();
      this.panes.moved();
    }
    void this.bridge.saveSettings(settings).catch(() => undefined);
  }

  lookAtScene(scene: Scene): void {
    this.ownStrip ??= this.strip.get();
    const sheets: readonly Sheet[] = scene.sheets
      .filter(
        (sheet, index, all) => all.findIndex((s) => s.place.uri === sheet.place.uri) === index,
      )
      .map((sheet, _, all) => ({
        uri: sheet.place.uri,
        view: "text",
        loose: false,
        width: all.length > 2 ? "half" : undefined,
        shareWithNext: all.length === 2 && sheet === all[0] ? EVEN_SHARE : undefined,
      }));
    flushSync(() => {
      this.state.patch({ shownScene: scene });
      this.strip.set({ sheets, activeUri: sheets[0]?.uri });
    });
    void this.loadShownFiles().then(() => {
      for (const { place } of scene.sheets.toReversed()) {
        this.showAnchor(place.uri, place.anchor.from);
      }
      const first = sheets[0];
      if (first) {
        this.goTo(first.uri);
      }
      this.panes.moved();
    });
  }

  backToOwnStrip(): void {
    const own = this.ownStrip;
    this.ownStrip = undefined;
    this.state.patch({ shownScene: undefined });
    if (own) {
      const left = this.strip.get().sheets.filter(({ uri }) => !sheetAt(own, uri));
      this.showStrip(own);
      left.forEach(({ uri }) => this.letGoOf(uri));
    }
  }

  keepScene(): void {
    const own = this.ownStrip ?? EMPTY_STRIP;
    const isNew = (sheet: Sheet): boolean => sheetAt(own, sheet.uri) === undefined;
    const added = pickSheets(this.strip.get().sheets, isNew);
    const { activeUri } = this.strip.get();
    this.ownStrip = undefined;
    this.state.patch({ shownScene: undefined });
    this.showStrip({ sheets: [...own.sheets, ...added], activeUri });
  }

  removeScene(scene: Scene): void {
    if (this.state.get().shownScene?.sceneId === scene.sceneId) {
      this.backToOwnStrip();
    }
    void this.bridge.removeScene({ sceneId: scene.sceneId }).catch(() => undefined);
  }

  goToAnswer(answerId: string): void {
    for (const question of this.glass.state.get().questions) {
      const answer = question.answers.find((given) => given.answerId === answerId);
      if (answer) {
        const uri = sheetOfAnswer(question, answer);
        const anchor = answer.place?.anchor ?? markAnswered(question, answer)?.anchor;
        this.glass.answersSeen([answerId]);
        this.state.patch({ openReplyId: uri === undefined ? question.questionId : undefined });
        this.goToPlace(uri, anchor, true);
      }
    }
  }

  goToPlace(uri: DocumentUri | undefined, anchor: Anchor | undefined, isForNotes = false): void {
    if (uri === undefined) {
      return;
    }
    const show = (): void => {
      this.activateSheet(uri);
      if (isForNotes) {
        this.glass.showAnswersOn(uri);
        this.stage.relayout();
        this.stage.showNotesOf(uri);
      } else {
        this.stage.show(uri);
      }
      if (anchor) {
        this.showAnchor(uri, anchor.from);
        const page = this.panes.at(uri, "page");
        page?.scrollTo(page.topOfOffset(anchor.from) ?? page.scrollTop());
      }
    };
    if (sheetAt(this.strip.get(), uri)) {
      show();
    } else {
      void this.openUri(uri).then(show);
    }
  }

  selectedLine(uri = this.strip.get().activeUri): string {
    const text = this.surfaces.at(uri)?.surface.selectedText.text ?? "";
    return text.includes("\n") ? "" : text;
  }

  markSelection(): void {
    const { activeUri } = this.strip.get();
    const file = this.surfaces.at(activeUri);
    if (activeUri === undefined || !file || !this.panes.at(activeUri, "text")) {
      return;
    }
    const grid = file.grid();
    this.glass.finishDrawing({
      uri: activeUri,
      space: "text",
      tool: "box",
      points: boxAround(grid, file.surface.selectedText.selection),
      grid,
    });
  }

  showAnchor(uri: DocumentUri, offset: number): void {
    const pane = this.panes.at(uri, "text");
    const grid = this.surfaces.at(uri)?.grid();
    if (pane && grid) {
      const line = grid.text.lineAt(Math.max(0, Math.min(grid.text.length, offset))).number;
      pane.scrollTo(Math.max(0, (line - 1) * grid.lineHeight - pane.element.clientHeight * 0.28));
    }
  }

  async attempt(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.reportProblem(error instanceof Error ? error.message : String(error));
    }
  }

  private focusActiveText(): void {
    const { activeUri } = this.strip.get();
    if (activeUri !== undefined) {
      this.focusText(activeUri);
    }
  }

  private stopTyping(): void {
    const { activeElement } = document;
    if (activeElement instanceof HTMLElement && activeElement.closest("[data-sheet]")) {
      activeElement.blur();
    }
  }

  private showAsPicture(uri: DocumentUri, isPicture: boolean): void {
    const panes = (["text", "page"] as const).flatMap((space) => this.panes.at(uri, space) ?? []);
    if (isPicture) {
      this.scrolledTo.set(uri, new Map(panes.map((pane) => [pane.space, pane.scrollTop()])));
    }
    this.surfaces.setPictured(uri, isPicture);
    if (!isPicture) {
      for (const pane of panes) {
        const top = this.scrolledTo.get(uri)?.get(pane.space);
        if (top !== undefined && top !== pane.scrollTop()) {
          pane.scrollTo(top);
        }
      }
      this.scrolledTo.delete(uri);
    }
  }

  private rearrange(uri: DocumentUri, next: StripState): void {
    const before = this.strip.get();
    if (next !== before) {
      this.earlier = [...this.earlier, { strip: before, movedUri: uri }].slice(-MOST_STEPS_BACK);
      flushSync(() => this.strip.set(next));
    }
  }

  arrangeSheet(uri: DocumentUri, target: DropTarget): void {
    const before = this.strip.get();
    if (target.kind === "off") {
      this.requestClose(uri);
      if (!sheetAt(this.strip.get(), uri)) {
        this.earlier = [...this.earlier, { strip: before, movedUri: uri }].slice(-MOST_STEPS_BACK);
      }
      return;
    }
    const known = sheetAt(before, uri);
    const sheet = known ?? { uri, view: firstViewOf(uri), loose: false };
    const next = arrange(before, sheet, target);
    if (next !== before) {
      this.rearrange(uri, { ...next, activeUri: uri });
      if (!known) {
        void this.loadDropped(uri);
      }
    }
  }

  private loadDropped(uri: DocumentUri): Promise<void> {
    return this.attempt(async () => {
      if (!(await this.canOpen(uri))) {
        this.removeSheet(uri);
        throw new Error(`${fileNameOf(uri)} could not be opened.`);
      }
      await this.loadShownFiles();
      this.session.makeActive(uri);
      if (!this.stage.isOverview) {
        this.focusText(uri);
      }
    });
  }

  resizeSheet(uri: DocumentUri, size: NewSize): void {
    const strip = this.strip.get();
    this.rearrange(
      uri,
      "share" in size ? setShare(strip, uri, size.share) : setWidth(strip, uri, size.width),
    );
  }

  private contentOf(sheet: Sheet): SheetContent {
    const text = this.surfaces.at(sheet.uri);
    const grid = text?.grid();
    const page = this.panes.at(sheet.uri, "page");
    const textHeight = grid && sheet.view !== "preview" ? grid.text.lines * grid.lineHeight : 0;
    return {
      view: sheet.view,
      width: sheet.width,
      columns: text?.columns ?? 0,
      columnWidth: this.surfaces.columnWidth,
      height: Math.max(textHeight, page?.contentHeight() ?? 0),
      hasNotes: this.state.get().shownScene === undefined && this.glass.showsAnswersOn(sheet.uri),
    };
  }

  private async restoreStrip(
    saved: Strip | null,
    activeUri: DocumentUri | undefined,
    unnamed: readonly DocumentUri[],
  ): Promise<void> {
    const known = saved?.sheets ?? [];
    const canOpen = await Promise.all(known.map((sheet) => this.canOpen(sheet.uri)));
    const sheets = pickSheets(known, (sheet) => canOpen[known.indexOf(sheet)] === true);
    this.earlier = [];
    const forgotten = unnamed
      .filter((uri) => !sheets.some((sheet) => sheet.uri === uri))
      .map((uri): Sheet => ({ uri, view: "text", loose: false }));
    const strip = { sheets: [...sheets, ...forgotten], activeUri: saved?.activeUri };
    const active = (sheetAt(strip, strip.activeUri) ?? strip.sheets[0])?.uri;
    flushSync(() => this.strip.set({ ...strip, activeUri: active }));
    await this.loadShownFiles();
    this.stage.startAt(active);
    if (activeUri !== undefined && !activeUri.startsWith("untitled:")) {
      await this.showOpened(activeUri, {});
      return;
    }
    this.session.makeActive(active);
    this.surfaces.at(active)?.surface.focus();
  }

  private async canOpen(uri: DocumentUri): Promise<boolean> {
    if (hasNoText(uri)) {
      return true;
    }
    const isOpen = await this.bridge.getBufferSnapshot({ uri });
    if (isOpen || uri.startsWith("untitled:")) {
      return isOpen !== null;
    }
    return this.bridge.openFile({ path: uri, activate: false }).then(
      () => true,
      () => false,
    );
  }

  private async loadShownFiles(): Promise<void> {
    await Promise.all(
      this.strip
        .get()
        .sheets.filter((sheet) => !hasNoText(sheet.uri))
        .map((sheet) => this.session.load(sheet.uri).catch(() => undefined)),
    );
    this.stage.relayout();
  }

  private showStrip(strip: StripState): void {
    flushSync(() => this.strip.set(strip));
    void this.loadShownFiles().then(() => {
      const isStillShown = this.strip.get().activeUri === strip.activeUri;
      if (strip.activeUri !== undefined && isStillShown) {
        this.goTo(strip.activeUri);
      }
    });
  }

  private switchToFolder(folder: PersistedFolderRecord): Promise<void> {
    this.wantedFolderId = folder.folderId;
    this.restoresUnderWay++;
    const switched = this.lastFolderSwitch
      .then(() => this.switchIfStillWanted(folder))
      .finally(() => {
        this.restored();
      });
    this.lastFolderSwitch = switched.catch(() => undefined);
    return switched;
  }

  private showWhenRestored(uri: DocumentUri, target: JumpTarget): void {
    if (this.restoresUnderWay > 0) {
      this.askedWhileRestoring = { uri, target };
    } else {
      this.lastShown = this.showOpened(uri, target);
    }
  }

  private showOpened(uri: DocumentUri, target: JumpTarget): Promise<void> {
    if (!hasNoText(uri)) {
      return this.session.mountBuffer(uri, target);
    }
    this.showPicture(uri);
    return this.bridge.leaveBuffer({ uri }).catch(() => undefined);
  }

  private restored(): void {
    this.restoresUnderWay--;
    const asked = this.askedWhileRestoring;
    if (this.restoresUnderWay === 0 && asked) {
      this.askedWhileRestoring = undefined;
      this.showWhenRestored(asked.uri, asked.target);
    }
  }

  private async answerRequest(requestId: string, request: WindowRequest): Promise<void> {
    await this.started.promise;
    await this.lastFolderSwitch;
    await this.lastShown;
    const outcome = await this.runRequest(this, request).catch((error: unknown) => ({
      problem: error instanceof Error ? error.message : String(error),
    }));
    await this.saveStripNow();
    await this.bridge.windowAnswered({ requestId, outcome });
  }

  async showInFileList(place: PlaceInFileList): Promise<void> {
    const { folder, settings } = this.state.get();
    const name = fileNameOf(place.uri);
    if (!folder) {
      throw new Error("No folder is open in the window. Open one with editor_open.");
    }
    if (place.uri !== folder.rootUri && !isInFolder(place.uri, folder.rootUri)) {
      throw new Error(
        `${name} is not in ${folder.rootPath}, the folder open in the window. Open its folder with editor_open.`,
      );
    }
    if (place.uri === folder.rootUri && place.kind === "closed_folder") {
      throw new Error(`${name} is the open folder, so the file list always shows what is in it.`);
    }
    if (!settings.filesOpen) {
      this.changeSettings({ filesOpen: true });
    }
    if (!(await this.tree.arrangeFor(place))) {
      throw new Error(`${name} could not be found in the file list.`);
    }
    this.state.patch({ placeToShow: { ...place } });
    await this.tree.saveNow();
  }

  private async switchIfStillWanted(folder: PersistedFolderRecord): Promise<void> {
    const { folder: before } = this.state.get();
    if (before?.folderId === folder.folderId || this.wantedFolderId !== folder.folderId) {
      return;
    }
    this.backToOwnStrip();
    await this.saveStripNow();
    this.isSwitchingFolder = true;
    try {
      await this.showFolder(folder, before === undefined);
    } finally {
      this.isSwitchingFolder = false;
    }
    await this.saveStripNow();
  }

  private async showFolder(folder: PersistedFolderRecord, isFirstFolder: boolean): Promise<void> {
    const left = this.strip.get().sheets.map((sheet) => sheet.uri);
    const saved = await this.bridge.loadStrip({ folderId: folder.folderId });
    this.state.patch({ folder, folderFiles: undefined, placeToShow: undefined });
    this.tree.openFolder(folder);
    this.glass.replaceDrafts(saved?.drafts ?? []);
    const unnamed = isFirstFolder ? left.filter((uri) => uri.startsWith("untitled:")) : [];
    await this.restoreStrip(saved, undefined, unnamed);
    for (const uri of left) {
      if (!sheetAt(this.strip.get(), uri)) {
        this.letGoOf(uri);
      }
    }
  }

  private showSheet(uri: DocumentUri, view: SheetView): void {
    const strip = this.strip.get();
    const shown = uri.startsWith("untitled:")
      ? { strip: addSheet(strip, uri, view), replacedUri: undefined }
      : showLoose(strip, uri, view);
    flushSync(() => this.strip.set(shown.strip));
    if (shown.replacedUri !== undefined) {
      this.letGoOf(shown.replacedUri);
    }
    this.stage.show(uri);
  }

  private fileShown(uri: DocumentUri, target: JumpTarget | undefined): void {
    const goesToLine = target?.line !== undefined;
    this.showSheet(uri, goesToLine ? "text" : firstViewOf(uri));
    if (goesToLine && sheetAt(this.strip.get(), uri)?.view === "preview") {
      flushSync(() => this.strip.set(setView(this.strip.get(), uri, "text")));
      this.stage.show(uri);
    }
  }

  private fileClosed(uri: DocumentUri): void {
    this.forgetStatus(uri);
    this.find.sheetClosed(uri);
    if (sheetAt(this.strip.get(), uri)) {
      this.strip.set(closeSheet(this.strip.get(), uri));
      this.stage.relayout();
      this.session.makeActive(this.strip.get().activeUri);
    }
  }

  private removeSheet(uri: DocumentUri): void {
    const wasActive = this.strip.get().activeUri === uri;
    flushSync(() => this.strip.set(closeSheet(this.strip.get(), uri)));
    this.stage.relayout();
    this.find.sheetClosed(uri);
    this.session.forget(uri);
    this.forgetStatus(uri);
    const { activeUri } = this.strip.get();
    if (wasActive && activeUri !== undefined && this.stage.isOverview) {
      this.activateSheet(activeUri);
    } else if (wasActive && activeUri !== undefined) {
      this.goTo(activeUri);
      this.focusText(activeUri);
    }
  }

  private letGoOf(uri: DocumentUri): void {
    if (!hasNoText(uri)) {
      this.find.sheetClosed(uri);
      this.session.forget(uri);
      this.forgetStatus(uri);
      void this.bridge.leaveBuffer({ uri }).catch(() => undefined);
    }
  }

  private fileStatusChanged(status: FileStatus): void {
    this.fileStatus.set(new Map(this.fileStatus.get()).set(status.uri, status));
    if (status.dirty || status.hasDiskConflict) {
      this.keepSheet(status.uri);
    }
  }

  private forgetStatus(uri: DocumentUri): void {
    const statuses = new Map(this.fileStatus.get());
    if (statuses.delete(uri)) {
      this.fileStatus.set(statuses);
    }
  }

  private handleEvent(event: AuthorityEvent): void {
    switch (event.kind) {
      case "folder_opened":
        this.folderOpened(event.folder);
        return;
      case "directory_changed":
        this.tree.directoryChanged(event.path);
        return;
      case "entry_moved":
        this.entryMoved(event.move, event.folders);
        return;
      case "entry_deleted":
        this.entryDeleted(event.entryUri);
        return;
      case "window_requested":
        void this.answerRequest(event.requestId, event.request).catch(() => undefined);
        return;
      case "agent_presence":
        this.state.patch({ presence: event.presence });
        return;
      case "question_changed":
        this.glass.questionChanged(event.question);
        this.stage.relayout();
        return;
      case "question_removed":
        this.glass.questionRemoved(event.questionId);
        if (this.state.get().openReplyId === event.questionId) {
          this.state.patch({ openReplyId: undefined });
        }
        this.stage.relayout();
        return;
      case "scene_shown":
        this.state.patch({
          scenes: [...this.state.get().scenes, event.scene],
        });
        this.lookAtScene(event.scene);
        return;
      case "scene_removed":
        this.state.patch({
          scenes: this.state.get().scenes.filter((scene) => scene.sceneId !== event.sceneId),
        });
        return;
      default:
    }
  }

  private entryMoved(move: FileMove, folders: readonly PersistedFolderRecord[]): void {
    const { scenes, shownScene, closingUri, recentFolders } = this.state.get();
    const isTyping = document.activeElement?.closest("[data-sheet]") !== null;
    const movedFolders = new Map(folders.map((folder) => [folder.folderId, folder]));
    this.state.patch({
      scenes: scenes.map((scene) => moveScene(scene, followFile(move))),
      shownScene: shownScene && moveScene(shownScene, followFile(move)),
      closingUri: closingUri && uriAfterMove(closingUri, move),
      recentFolders: recentFolders.map((folder) => movedFolders.get(folder.folderId) ?? folder),
    });
    this.fileStatus.set(
      new Map(
        [...this.fileStatus.get().values()].map((status) => {
          const uri = uriAfterMove(status.uri, move);
          return [uri, { ...status, uri }];
        }),
      ),
    );
    this.closeOnceSaved = this.closeOnceSaved && {
      ...this.closeOnceSaved,
      uri: uriAfterMove(this.closeOnceSaved.uri, move),
    };
    this.glass.entryMoved(move);
    this.find.entryMoved(move);
    this.ownStrip = this.ownStrip && stripAfterMove(this.ownStrip, move);
    this.earlier = this.earlier.map(({ strip, movedUri }) => ({
      strip: stripAfterMove(strip, move),
      movedUri: uriAfterMove(movedUri, move),
    }));
    flushSync(() => this.strip.set(stripAfterMove(this.strip.get(), move)));
    this.stage.relayout();
    this.tree.entryMoved(move);
    if (isTyping) {
      this.focusActiveText();
    }
  }

  private entryDeleted(entryUri: DocumentUri): void {
    const isGone = ({ uri }: Sheet): boolean =>
      (uri === entryUri || isInFolder(uri, entryUri)) && !this.fileStatus.get().get(uri)?.dirty;
    for (const { uri } of this.strip.get().sheets.filter(isGone)) {
      this.removeSheet(uri);
    }
    this.ownStrip = this.ownStrip?.sheets
      .filter(isGone)
      .reduce((strip, { uri }) => closeSheet(strip, uri), this.ownStrip);
  }

  private scenesFollow(uri: DocumentUri, change: ChangeSet | undefined): void {
    const { scenes, shownScene } = this.state.get();
    if (change && scenes.some((scene) => sceneTouches(scene, uri))) {
      const follow = followText(uri, change);
      this.state.patch({
        scenes: scenes.map((scene) => moveScene(scene, follow)),
        shownScene: shownScene && moveScene(shownScene, follow),
      });
    }
  }

  private folderOpened(folder: PersistedFolderRecord): void {
    const { recentFolders } = this.state.get();
    this.state.patch({
      recentFolders: [
        folder,
        ...recentFolders.filter((known) => known.folderId !== folder.folderId),
      ],
    });
    void this.attempt(() => this.switchToFolder(folder));
  }

  private saveStripSoon(): void {
    if (this.saveTimer === undefined && this.state.get().isReady) {
      this.saveTimer = setTimeout(() => {
        void this.saveStripNow();
      }, SAVE_STRIP_AFTER_MS);
    }
  }

  async saveStripNow(): Promise<void> {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const { folder, isReady, authorityLost } = this.state.get();
    if (!isReady || authorityLost || this.isSwitchingFolder) {
      return;
    }
    const { sheets, activeUri } = this.ownStrip ?? this.strip.get();
    await this.bridge
      .saveStrip({
        folderId: folder?.folderId ?? null,
        sheets,
        activeUri,
        drafts: this.glass.state.get().drafts,
      })
      .catch(() => undefined);
  }
}
