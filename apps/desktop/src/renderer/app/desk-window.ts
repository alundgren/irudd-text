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
  RecoveryStatus,
  SavedArrangement,
  Scene,
  SheetView,
  StashGesture,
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
  arrangementAfterMove,
  uriAfterMove,
  type ChangeSet,
  type DocumentUri,
  type FileMove,
} from "@irudd-text/core";
import { flushSync } from "react-dom";
import type { DesktopBridge } from "../../ipc.contract.ts";
import { FolderTree } from "../files/folder-tree.ts";
import {
  fileNameOf,
  firstViewOf,
  hasNoText,
  pathInFolder,
  previewKindOf,
  uriInFolder,
} from "../shared/file-names.ts";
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
import { Pinch } from "../sheets/pinch.ts";
import type { HandPoint } from "../sheets/sheet-in-hand.ts";
import { Stage } from "../sheets/stage.ts";
import { NO_SEARCH, foundInStash, searchFor, type StashSearch } from "../sheets/stash-search.ts";
import type { DropTarget } from "../sheets/drop-targets.ts";
import {
  EVEN_SHARE,
  MOST_SHOWN,
  NOTHING_OPEN,
  activate,
  closeSheet,
  fillWithLone,
  goBackTo,
  isFull,
  keptTogether,
  moveInStash,
  putAway,
  putInStash,
  restoredFrom,
  setShare,
  setView,
  sheetAt,
  showIn,
  showInstead,
  stashOf,
  type Arrangement,
  type Change,
  type Side,
  type Sheet,
} from "../sheets/arrangement.ts";
import { areasOfMarks } from "./mark-areas.ts";
import {
  LazyFileTree,
  LazyPagePane,
  LazySheetViewChoice,
  LazyStashTextPreview,
} from "./lazy-views.ts";

const SAVE_AFTER_MS = 200;

function asksForLessMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const MOST_STEPS_BACK = 50;
const FIRST_SETTINGS: WindowSettings = {
  textSize: 14,
  calmMotion: false,
  filesOpen: true,
  stashGesture: "swipe_top_edge",
};
const HEALTHY_RECOVERY: RecoveryStatus = { isProtected: true, wasDamaged: false };

export const SMALLEST_TEXT = 10;
export const LARGEST_TEXT = 24;

export type WindowRequestRunner = (
  desk: DeskWindow,
  request: WindowRequest,
) => Promise<WindowOutcome>;

export interface ScrollPlace {
  readonly top: number;
  readonly left: number;
}

const AT_TOP: ScrollPlace = { top: 0, left: 0 };

export interface Naming {
  readonly kind: "file" | "folder" | "rename";
  readonly path: string;
}

function isSameStatus(one: FileStatus, other: FileStatus): boolean {
  return (
    one.dirty === other.dirty &&
    one.hasDiskConflict === other.hasDiskConflict &&
    one.readOnly === other.readOnly
  );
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
  readonly recovery: RecoveryStatus;
  readonly damagedNoticeDismissed: boolean;
}

export class DeskWindow {
  readonly bridge: DesktopBridge;
  readonly state = new Store<DeskState>({
    isReady: false,
    folder: undefined,
    recentFolders: [],
    folderFiles: undefined,
    settings: FIRST_SETTINGS,
    presence: { canSendMarks: false, agents: [] },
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
    recovery: HEALTHY_RECOVERY,
    damagedNoticeDismissed: false,
  });
  readonly arrangement = new Store<Arrangement>(NOTHING_OPEN);
  readonly stashSearch = new Store<StashSearch>(NO_SEARCH);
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
  private stashLoaded: Promise<void> = Promise.resolve();
  private wakeDeferredStash: (() => void) | undefined;
  private readonly notLoadedYet = new Set<DocumentUri>();
  private readonly loadingStashed = new Map<DocumentUri, Promise<void>>();
  private readonly closingInAuthority = new Map<DocumentUri, Promise<void>>();
  private ownArrangement: Arrangement | undefined;
  private lastSavedStructure: Arrangement | undefined;
  private saveQueued = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private isSwitchingFolder = false;
  private lastFolderSwitch: Promise<void> = Promise.resolve();
  private wantedFolderId: string | undefined;
  private restoresUnderWay = 0;
  private askedWhileRestoring:
    | { readonly uri: DocumentUri; readonly target: JumpTarget }
    | undefined;
  private closeOnceSaved: { readonly uri: DocumentUri; readonly finish: () => void } | undefined;
  private earlier: readonly Arrangement[] = [];
  private currentUri: DocumentUri | undefined;
  private previousUri: DocumentUri | undefined;
  private receivedRecoveryEvent = false;
  private readonly pinching = new Pinch();
  private savedScroll = new Map<DocumentUri, Map<"text" | "page", ScrollPlace>>();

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
      arrangement: this.arrangement,
      stashOrder: () => this.stashOrder(),
      hasNotes: (uri) =>
        this.state.get().shownScene === undefined && this.glass.showsAnswersOn(uri),
      showAsPicture: (uri, isPicture) => this.showAsPicture(uri, isPicture),
      isCalm: () => this.state.get().settings.calmMotion || asksForLessMotion(),
      pageAt: (uri) => this.panes.at(uri, "page")?.element,
      onPageMoved: this.panes.moved,
      renderNow: (change) => flushSync(change),
      onDropped: (uri, target) => this.arrangeSheet(uri, target),
      onPulledUp: (uri) => this.putAway(uri),
      onShared: (share) => this.shareWindow(share),
      onStashLeft: () => this.arrangement.set(fillWithLone(this.arrangement.get())),
    });
    this.glass = new Glass({
      bridge,
      folderId: () => this.state.get().folder?.folderId ?? null,
      agents: () => this.state.get().presence.agents,
      onMarksChanged: () => this.saveArrangementDebounced(),
      areasToPicture: (uris) => areasOfMarks(this.panes, uris),
      reportProblem: this.reportProblem,
    });
    this.find = new FindInSheet(this.surfaces);
    this.tree = new FolderTree(bridge);
    this.session = new DesktopSession({
      bridge,
      mountSurface: this.surfaces.mount,
      batchMount: this.surfaces.batchAttach,
      onAuthorityLost: () => this.state.patch({ authorityLost: true }),
      onFileStatusChange: (status) => this.fileStatusChanged(status),
      onFileProblem: this.reportProblem,
      onShowAsked: (uri, target) => this.showWhenRestored(uri, target),
      onFileShown: (uri, target) => this.fileShown(uri, target),
      onFileSaved: (uri, isDirty) => this.fileSaved(uri, isDirty),
      onFileClosed: (uri) => this.fileClosed(uri),
      canFocusText: (uri) => sheetAt(this.arrangement.get(), uri)?.view !== "preview",
      onOtherEvent: (event) => this.handleEvent(event),
    });
    this.arrangement.subscribe(() => {
      this.rememberPrevious();
      const current = this.arrangement.get();
      const previous = this.lastSavedStructure;
      this.lastSavedStructure = current;
      const isOnlyShareChange =
        previous !== undefined &&
        previous.activeUri === current.activeUri &&
        previous.sheets === current.sheets &&
        previous.shown === current.shown &&
        previous.share !== current.share;
      if (isOnlyShareChange) {
        this.saveArrangementDebounced();
      } else {
        this.saveArrangementSoon();
      }
    });
  }

  readonly lastTextChange = new Store<{ readonly uri: DocumentUri | undefined }>({
    uri: undefined,
  });

  readonly reportProblem = (problem: string): void => {
    this.state.patch({ problem });
  };

  async start(fontsLoaded: Promise<unknown> = Promise.resolve()): Promise<void> {
    this.restoresUnderWay++;
    const editorStateRequest = this.bridge
      .getEditorState({ includeActiveSnapshot: true })
      .then((state) => {
        if (state.activeSnapshot) {
          this.session.acceptSnapshot(state.activeSnapshot.summary.uri, state.activeSnapshot);
        }
        return state;
      });
    const [desk, { activeUri, buffers, recovery }] = await Promise.all([
      this.bridge.loadDesk({}),
      editorStateRequest,
    ]);
    const folder = desk.folder ?? undefined;
    const settings = { ...FIRST_SETTINGS, ...desk.settings };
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
      ...(recovery === undefined || this.receivedRecoveryEvent ? {} : { recovery }),
    });
    this.tree.openFolder(folder);
    const fileTreeLoaded =
      folder && settings.filesOpen ? LazyFileTree.preload().catch(() => undefined) : undefined;
    this.glass.load(desk.arrangement?.drafts ?? [], desk.questions);
    const unnamed = buffers
      .map((buffer) => buffer.uri)
      .filter((uri) => uri.startsWith("untitled:"));
    await Promise.all([
      this.restoreArrangement(desk.arrangement, activeUri, unnamed, fontsLoaded, true),
      fileTreeLoaded,
    ]);
    this.state.patch({ isReady: true });
    this.restored();
    this.started.resolve();
  }

  openPath(path: string, target: JumpTarget = {}): Promise<void> {
    if (previewKindOf(path as DocumentUri) !== undefined) {
      void LazyPagePane.preload().catch(() => undefined);
      void LazySheetViewChoice.preload().catch(() => undefined);
    }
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
    this.showSheet(uri);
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
      const current = this.state.get();
      if (current.folder?.folderId !== folder.folderId) {
        return;
      }
      const existing = current.folderFiles;
      if (
        existing &&
        existing.truncated === folderFiles.truncated &&
        existing.paths.length === folderFiles.paths.length &&
        existing.paths.every((entry, index) => entry === folderFiles.paths[index])
      ) {
        return;
      }
      this.state.patch({ folderFiles });
    }
  }

  goTo(uri: DocumentUri): void {
    const sheet = sheetAt(this.arrangement.get(), uri);
    if (sheet) {
      this.rearrange(showInstead(this.arrangement.get(), sheet, this.mustKeep));
      if (this.notLoadedYet.has(uri)) {
        void this.loadStashed(uri);
      }
      this.session.makeActive(uri);
      this.stage.showWindow(uri);
    }
  }

  takeDown(uri: DocumentUri): void {
    const { shown } = this.arrangement.get();
    if (shown.includes(uri)) {
      this.goTo(uri);
    } else {
      this.fillWindow(uri);
    }
    this.focusText(uri);
  }

  fillWindow(uri: DocumentUri): void {
    this.arrangeSheet(uri, { kind: "window", at: "full" });
  }

  showAt(uri: DocumentUri, at: Side): void {
    if (this.arrangement.get().shown.every((other) => other === uri)) {
      this.openStash();
    }
    this.arrangeSheet(uri, { kind: "window", at });
  }

  showBeside(uri: DocumentUri): void {
    const at = this.arrangement.get().loneAt === "right" ? "left" : "right";
    this.arrangeSheet(uri, { kind: "window", at });
    this.leaveStash();
  }

  async showPrevious(): Promise<void> {
    const { previousUri: uri } = this;
    if (uri === undefined) {
      return;
    }
    if (sheetAt(this.arrangement.get(), uri)) {
      this.goTo(uri);
      this.focusText(uri);
    } else if (!uri.startsWith("untitled:")) {
      await this.openUri(uri);
    }
  }

  activateSheet(uri: DocumentUri): void {
    this.surfaces.clearPendingFocus(uri);
    this.arrangement.set(activate(this.arrangement.get(), uri));
    this.session.makeActive(this.arrangement.get().activeUri);
  }

  showText(uri: DocumentUri): boolean {
    const sheet = sheetAt(this.arrangement.get(), uri);
    if (!sheet || !this.surfaces.at(uri)) {
      return false;
    }
    this.stage.leaveCloseUp();
    if (sheet.view === "preview") {
      this.changeView(uri, "text");
    }
    if (!this.stage.isReadable(uri)) {
      this.goTo(uri);
    }
    return true;
  }

  focusText(uri: DocumentUri): void {
    if (sheetAt(this.arrangement.get(), uri)?.view === "preview") {
      this.surfaces.clearPendingFocus();
      return;
    }
    this.surfaces.at(uri)?.focus();
  }

  scrollOf(uri: DocumentUri, space: "text" | "page"): ScrollPlace {
    return this.savedScroll.get(uri)?.get(space) ?? AT_TOP;
  }

  rememberScroll(uri: DocumentUri, space: "text" | "page", place: ScrollPlace): void {
    if (!sheetAt(this.arrangement.get(), uri)) {
      return;
    }
    let bySpace = this.savedScroll.get(uri);
    if (!bySpace) {
      bySpace = new Map();
      this.savedScroll.set(uri, bySpace);
    }
    bySpace.set(space, place);
  }

  putAway(uri: DocumentUri): void {
    void LazyStashTextPreview.preload().catch(() => undefined);
    this.rearrange({ arrangement: putAway(this.arrangement.get(), uri), closed: [] });
    this.followWindow();
  }

  moveInStash(uri: DocumentUri, before: DocumentUri | undefined): void {
    const arrangement = this.arrangement.get();
    const sheet = sheetAt(arrangement, uri);
    if (sheet) {
      this.rearrange({ arrangement: moveInStash(arrangement, sheet, before), closed: [] });
    }
  }

  stashBy(gesture: StashGesture, uri: DocumentUri): void {
    if (this.state.get().settings.stashGesture === gesture) {
      this.putAway(uri);
    }
  }

  shareWindow(share: number): void {
    this.rearrange({ arrangement: setShare(this.arrangement.get(), share), closed: [] });
  }

  stashOrder(): readonly DocumentUri[] {
    const stash = stashOf(this.arrangement.get());
    return this.stage.isStashOpen
      ? foundInStash(stash, this.stashSearch.get().words, this.pathOf)
      : stash;
  }

  searchStash(words: string): void {
    const stash = stashOf(this.arrangement.get());
    this.stashSearch.set(searchFor(stash, words, this.pathOf, fileNameOf));
    this.stage.relayout();
    this.seePicked();
  }

  pickInStash(uri: DocumentUri | undefined): void {
    this.stashSearch.patch({ pickedUri: uri });
    this.seePicked();
  }

  private seePicked(): void {
    const { pickedUri } = this.stashSearch.get();
    if (pickedUri !== undefined) {
      this.stage.seeCard(pickedUri);
    }
  }

  private readonly pathOf = (uri: DocumentUri): string =>
    pathInFolder(uri, this.state.get().folder?.rootUri);

  get canMark(): boolean {
    return this.state.get().presence.canSendMarks;
  }

  chooseTool(tool: Tool): void {
    if (tool !== "cursor") {
      this.leaveStash();
    }
    this.glass.choose(tool);
  }

  openStash(): void {
    if (this.stage.isStashOpen) {
      return;
    }
    this.wakeDeferredStash?.();
    void LazyStashTextPreview.preload().catch(() => undefined);
    this.stopTyping();
    this.glass.choose("cursor");
    this.stashSearch.set(NO_SEARCH);
    this.stage.openStash();
  }

  leaveStash(): void {
    if (this.stage.isStashOpen) {
      this.stage.leaveStash();
      this.focusActiveText();
    }
  }

  pinch(pixels: number, atMs: number, uri: DocumentUri | undefined): void {
    const direction = this.pinching.turn(pixels, atMs);
    if (this.stage.view.get().heldUri !== undefined) {
      return;
    }
    if (direction === "out") {
      this.openStash();
    } else if (direction === "in" && this.stage.isStashOpen) {
      if (uri === undefined) {
        this.leaveStash();
      } else {
        this.takeDown(uri);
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
    if (!this.stage.isStashOpen) {
      this.focusActiveText();
    }
  }

  async undoArranging(): Promise<void> {
    const last = this.earlier.at(-1);
    if (!last) {
      return;
    }
    this.earlier = this.earlier.slice(0, -1);
    const now = this.arrangement.get();
    const lost = last.sheets.map(({ uri }) => uri).filter((uri) => !sheetAt(now, uri));
    const canReopen = await Promise.all(lost.map((uri) => this.openAndLoad(uri)));
    const reopened = lost.filter((_uri, index) => canReopen[index]);
    this.apply(goBackTo(last, this.arrangement.get(), reopened, this.mustKeep));
    await this.loadOpenFiles();
    this.followWindow();
  }

  changeView(uri: DocumentUri, view: SheetView): void {
    this.stage.leaveCloseUp();
    flushSync(() => this.arrangement.set(setView(this.arrangement.get(), uri, view)));
    this.stage.relayout();
  }

  requestClose(uri: DocumentUri | undefined = this.arrangement.get().activeUri): void {
    if (uri === undefined) {
      return;
    }
    if (this.notLoadedYet.has(uri)) {
      void this.loadStashed(uri).then(() => {
        if (this.isKept(uri)) {
          this.requestClose(uri);
        }
      });
      return;
    }
    if (this.fileStatus.get().get(uri)?.dirty) {
      this.goTo(uri);
      this.state.patch({ closingUri: uri });
      return;
    }
    const before = this.arrangement.get();
    this.rearrange({ arrangement: closeSheet(before, uri), closed: [uri] });
    this.followIfLeft(before, uri);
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
    this.loseSheet(uri);
    return this.attempt(() => this.bridge.closeBuffer({ uri }));
  }

  async save(uri: DocumentUri | undefined = this.arrangement.get().activeUri): Promise<void> {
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
    this.ownArrangement ??= this.arrangement.get();
    this.earlier = [];
    const uris = [...new Set(scene.sheets.map(({ place }) => place.uri))];
    const shown = uris.slice(0, MOST_SHOWN);
    flushSync(() => {
      this.state.patch({ shownScene: scene });
      this.arrangement.set({
        sheets: uris.map((uri) => ({ uri, view: "text", stashed: true })),
        shown,
        share: EVEN_SHARE,
        loneAt: "full",
        activeUri: shown[0],
      });
    });
    void this.loadOpenFiles().then(() => {
      if (shown[0] !== undefined) {
        this.goTo(shown[0]);
      }
      this.showPlacesOf(scene);
      this.panes.moved();
      void this.stage.whenStill().then(() => {
        if (this.state.get().shownScene === scene) {
          this.showPlacesOf(scene, shown);
        }
      });
    });
  }

  private showPlacesOf(scene: Scene, except: readonly DocumentUri[] = []): void {
    for (const { place } of scene.sheets.toReversed()) {
      if (!except.includes(place.uri)) {
        this.showAnchor(place.uri, place.anchor.from);
      }
    }
  }

  backToOwnFiles(): void {
    const own = this.ownArrangement;
    if (own) {
      const scene = this.arrangement.get().sheets;
      const closed = scene.map(({ uri }) => uri).filter((uri) => !sheetAt(own, uri));
      this.leaveScene({ arrangement: own, closed });
    }
  }

  keepScene(): void {
    const own = this.ownArrangement ?? NOTHING_OPEN;
    this.leaveScene(keptTogether(own, this.arrangement.get(), this.mustKeep));
  }

  private leaveScene(change: Change): void {
    this.ownArrangement = undefined;
    this.earlier = [];
    this.state.patch({ shownScene: undefined });
    this.apply(change);
    void this.loadOpenFiles();
    this.followWindow();
  }

  removeScene(scene: Scene): void {
    if (this.state.get().shownScene?.sceneId === scene.sceneId) {
      this.backToOwnFiles();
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
      this.goTo(uri);
      if (isForNotes) {
        this.glass.showAnswersOn(uri);
        this.stage.relayout();
      }
      if (anchor) {
        this.showAnchor(uri, anchor.from);
        const page = this.panes.at(uri, "page");
        page?.scrollTo(page.topOfOffset(anchor.from) ?? page.scrollTop());
      }
    };
    if (sheetAt(this.arrangement.get(), uri)) {
      show();
    } else {
      void this.openUri(uri).then(show);
    }
  }

  selectedLine(uri = this.arrangement.get().activeUri): string {
    const text = this.surfaces.at(uri)?.selectedText.text ?? "";
    return text.includes("\n") ? "" : text;
  }

  markSelection(): void {
    const { activeUri } = this.arrangement.get();
    const file = this.surfaces.at(activeUri);
    if (!this.canMark || activeUri === undefined || !file || !this.panes.at(activeUri, "text")) {
      return;
    }
    const grid = file.grid();
    this.glass.finishDrawing({
      uri: activeUri,
      space: "text",
      tool: "box",
      points: boxAround(grid, file.selectedText.selection),
      grid,
    });
  }

  showAnchor(uri: DocumentUri, offset: number): void {
    const pane = this.panes.at(uri, "text");
    const grid = this.surfaces.at(uri)?.grid();
    if (!grid) {
      return;
    }
    const line = grid.text.lineAt(Math.max(0, Math.min(grid.text.length, offset))).number;
    const height = pane?.element.clientHeight || this.stage.sheetHeight();
    const top = Math.max(0, (line - 1) * grid.lineHeight - height * 0.28);
    this.rememberScroll(uri, "text", { top, left: 0 });
    if (pane) {
      pane.scrollTo(top);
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
    const { activeUri } = this.arrangement.get();
    if (activeUri !== undefined) {
      this.focusText(activeUri);
    }
  }

  private stopTyping(): void {
    this.surfaces.clearPendingFocus();
    const { activeElement } = document;
    if (activeElement instanceof HTMLElement && activeElement.closest("[data-sheet]")) {
      activeElement.blur();
    }
  }

  private showAsPicture(uri: DocumentUri, isPicture: boolean): void {
    const panes = (["text", "page"] as const).flatMap((space) => this.panes.at(uri, space) ?? []);
    if (isPicture) {
      if (!this.surfaces.isPictured(uri)) {
        for (const pane of panes) {
          const isSettled = pane.isScrollSettled?.() ?? true;
          if (isSettled && (pane.element.clientHeight > 0 || pane.element.clientWidth > 0)) {
            this.rememberScroll(uri, pane.space, {
              top: pane.scrollTop(),
              left: pane.scrollLeft(),
            });
          }
        }
      }
      this.surfaces.setPictured(uri, true);
      return;
    }
    this.surfaces.setPictured(uri, false);
    for (const pane of panes) {
      const saved = this.scrollOf(uri, pane.space);
      if (saved.top !== pane.scrollTop()) {
        pane.scrollTo(saved.top);
      }
      if (pane.space === "text" && saved.left !== pane.element.scrollLeft) {
        pane.element.scrollLeft = saved.left;
      }
    }
  }

  isSavedAndLoaded(uri: DocumentUri): boolean {
    return !this.notLoadedYet.has(uri) && !this.fileStatus.get().get(uri)?.dirty;
  }

  private readonly mustKeep = (uri: DocumentUri): boolean => {
    if (this.notLoadedYet.has(uri)) {
      return true;
    }
    const status = this.fileStatus.get().get(uri);
    return (
      status?.dirty === true || status?.hasDiskConflict === true || this.glass.hasUnsentMarksOn(uri)
    );
  };

  private rearrange(change: Change): void {
    const before = this.arrangement.get();
    const { sheets, shown, share } = change.arrangement;
    if (sheets !== before.sheets || shown !== before.shown || share !== before.share) {
      this.earlier = [...this.earlier, before].slice(-MOST_STEPS_BACK);
    }
    this.apply(change);
  }

  private apply({ arrangement: wanted, closed }: Change): void {
    const arrangement = this.stage.isStashOpen ? wanted : fillWithLone(wanted);
    if (arrangement !== this.arrangement.get()) {
      flushSync(() => {
        this.arrangement.set(arrangement);
        this.stage.followArrangement();
      });
      this.stage.relayout();
    }
    const { closingUri } = this.state.get();
    if (closingUri !== undefined && !arrangement.shown.includes(closingUri)) {
      this.state.patch({ closingUri: undefined });
    }
    closed.forEach((uri) => this.letGoOf(uri));
  }

  private followWindow(): void {
    const { sheets, activeUri } = this.arrangement.get();
    this.session.makeActive(activeUri);
    if (sheets.length === 0) {
      this.leaveStash();
    } else if (!this.stage.isStashOpen) {
      this.focusActiveText();
    }
  }

  private rememberPrevious(): void {
    const { activeUri } = this.arrangement.get();
    const isOwn = this.state.get().shownScene === undefined;
    if (isOwn && activeUri !== undefined && activeUri !== this.currentUri) {
      this.previousUri = this.currentUri;
      this.currentUri = activeUri;
    }
  }

  arrangeSheet(uri: DocumentUri, target: DropTarget): void {
    if (target.kind === "off") {
      this.requestClose(uri);
    } else if (target.kind === "away" && sheetAt(this.arrangement.get(), uri)) {
      this.putAway(uri);
    } else if (target.kind === "away") {
      this.bringSheet(uri, { kind: "stash", before: undefined });
    } else if (target.kind !== "home") {
      this.bringSheet(uri, target);
    }
  }

  private bringSheet(
    uri: DocumentUri,
    target: Extract<DropTarget, { readonly kind: "window" | "stash" }>,
  ): void {
    const before = this.arrangement.get();
    const known = sheetAt(before, uri);
    const sheet = known ?? { uri, view: firstViewOf(uri), stashed: false };
    this.rearrange(
      target.kind === "window"
        ? showIn(before, sheet, target.at, this.mustKeep)
        : { arrangement: putInStash(before, sheet, target.before), closed: [] },
    );
    if (target.kind === "window" && isFull(this.arrangement.get())) {
      this.stage.showWindow(uri);
    }
    if (known) {
      if (this.notLoadedYet.has(uri)) {
        void this.loadStashed(uri);
      }
      this.followWindow();
    } else {
      void this.loadDropped(uri);
    }
  }

  private loadDropped(uri: DocumentUri): Promise<void> {
    return this.attempt(async () => {
      if (!(await this.openAndLoad(uri))) {
        this.loseSheet(uri);
        throw new Error(`${fileNameOf(uri)} could not be opened.`);
      }
      await this.loadOpenFiles();
      this.followWindow();
    });
  }

  private async restoreArrangement(
    saved: SavedArrangement | null,
    askedUri: DocumentUri | undefined,
    unnamed: readonly DocumentUri[],
    readyBeforeMount: Promise<unknown> = Promise.resolve(),
    deferStashLoad = false,
  ): Promise<void> {
    const known = saved ?? NOTHING_OPEN;
    const missing = new Set<DocumentUri>();
    const initialCandidates = askedUri !== undefined ? [...known.shown, askedUri] : known.shown;
    const preloadPreviews = initialCandidates.some((uri) => previewKindOf(uri) !== undefined)
      ? Promise.all([
          LazyPagePane.preload().catch(() => undefined),
          LazySheetViewChoice.preload().catch(() => undefined),
        ])
      : undefined;
    await Promise.all([
      ...known.shown.map(async (uri) => {
        if (!(await this.openAndLoad(uri))) {
          missing.add(uri);
        }
      }),
      preloadPreviews,
      readyBeforeMount,
    ]);
    const arrangement = restoredFrom(known, (uri) => !missing.has(uri), unnamed);
    this.earlier = [];
    this.currentUri = undefined;
    this.previousUri = undefined;
    this.stashSearch.set(NO_SEARCH);
    this.markUnloadedStash(arrangement);
    flushSync(() => this.arrangement.set(arrangement));
    this.stage.startInWindow();
    this.stashLoaded = (deferStashLoad ? this.loadStashAfterPaint() : this.loadStashSoon()).catch(
      () => undefined,
    );
    if (askedUri !== undefined && !askedUri.startsWith("untitled:")) {
      await this.showOpened(askedUri, {});
      return;
    }
    this.session.makeActive(arrangement.activeUri);
    this.focusActiveText();
  }

  private markUnloadedStash(arrangement: Arrangement): void {
    const { shown, sheets } = arrangement;
    this.notLoadedYet.clear();
    for (const { uri } of sheets) {
      if (!shown.includes(uri) && !hasNoText(uri)) {
        this.notLoadedYet.add(uri);
      }
    }
  }

  private async loadStashAfterPaint(): Promise<void> {
    if (this.notLoadedYet.size === 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      let done = false;
      let frameId: number | undefined;
      let timerId: ReturnType<typeof setTimeout> | undefined;
      const finish = (): void => {
        if (done) {
          return;
        }
        done = true;
        if (frameId !== undefined && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(frameId);
        }
        if (timerId !== undefined) {
          clearTimeout(timerId);
        }
        if (this.wakeDeferredStash === finish) {
          this.wakeDeferredStash = undefined;
        }
        resolve();
      };
      this.wakeDeferredStash = finish;
      if (typeof requestAnimationFrame === "function") {
        frameId = requestAnimationFrame(() => {
          frameId = undefined;
          timerId = setTimeout(finish, 0);
        });
      } else {
        timerId = setTimeout(finish, 0);
      }
    });
    await this.loadStashSoon();
  }

  private async openAndLoad(uri: DocumentUri): Promise<boolean> {
    if (hasNoText(uri) || this.session.fileAt(uri)) {
      return true;
    }
    const pendingClose = this.closingInAuthority.get(uri);
    if (pendingClose) {
      await pendingClose;
    }
    if (uri.startsWith("untitled:")) {
      return Boolean(await this.session.load(uri).catch(() => undefined));
    }
    return Boolean(await this.session.openAndLoad(uri).catch(() => undefined));
  }

  private async loadStashSoon(): Promise<void> {
    while (this.notLoadedYet.size > 0) {
      const next = this.notLoadedYet.values().next().value;
      if (next === undefined) {
        break;
      }
      if (this.isKept(next)) {
        await this.loadStashed(next);
      } else {
        this.notLoadedYet.delete(next);
      }
    }
  }

  private loadStashed(uri: DocumentUri): Promise<void> {
    const inFlight = this.loadingStashed.get(uri);
    if (inFlight) {
      return inFlight;
    }
    const loading = this.runLoadStashed(uri).finally(() => {
      if (this.loadingStashed.get(uri) === loading) {
        this.loadingStashed.delete(uri);
      }
    });
    this.loadingStashed.set(uri, loading);
    return loading;
  }

  private async runLoadStashed(uri: DocumentUri): Promise<void> {
    const isThere = await this.openAndLoad(uri);
    this.notLoadedYet.delete(uri);
    if (!this.isKept(uri)) {
      if (!uri.startsWith("untitled:")) {
        this.letGoOf(uri);
      }
    } else if (!isThere) {
      this.ownArrangement = this.ownArrangement && closeSheet(this.ownArrangement, uri);
      this.loseSheet(uri);
    } else if (this.arrangement.get().activeUri === uri) {
      this.followWindow();
    }
  }

  private isKept(uri: DocumentUri): boolean {
    return [this.arrangement.get(), this.ownArrangement].some(
      (arrangement) => arrangement !== undefined && sheetAt(arrangement, uri) !== undefined,
    );
  }

  private async loadOpenFiles(): Promise<void> {
    await Promise.all(
      this.arrangement
        .get()
        .sheets.filter((sheet) => !hasNoText(sheet.uri))
        .map((sheet) => this.session.load(sheet.uri).catch(() => undefined)),
    );
    this.stage.relayout();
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
      const previous = this.askedWhileRestoring;
      if (previous && previous.uri !== uri) {
        this.session.dropPendingSnapshot(previous.uri);
      }
      this.askedWhileRestoring = { uri, target };
    } else {
      this.lastShown = this.showOpened(uri, target);
    }
  }

  private showOpened(uri: DocumentUri, target: JumpTarget): Promise<void> {
    if (!hasNoText(uri)) {
      return this.session.mountBuffer(uri, target);
    }
    this.session.forget(uri);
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
    this.wakeDeferredStash?.();
    await this.stashLoaded;
    await this.lastShown;
    const outcome = await this.runRequest(this, request).catch((error: unknown) => ({
      problem: error instanceof Error ? error.message : String(error),
    }));
    await this.saveArrangementNow();
    await this.bridge.windowAnswered({ requestId, outcome });
  }

  async showInFileList(place: PlaceInFileList): Promise<void> {
    const { folder } = this.state.get();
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
    const [arranged] = await Promise.all([this.tree.arrangeFor(place), LazyFileTree.preload()]);
    if (!arranged) {
      throw new Error(`${name} could not be found in the file list.`);
    }
    if (!this.state.get().settings.filesOpen) {
      this.changeSettings({ filesOpen: true });
    }
    this.state.patch({ placeToShow: { ...place } });
    await this.tree.saveNow();
  }

  private async switchIfStillWanted(folder: PersistedFolderRecord): Promise<void> {
    const { folder: before } = this.state.get();
    if (before?.folderId === folder.folderId || this.wantedFolderId !== folder.folderId) {
      return;
    }
    this.wakeDeferredStash?.();
    await this.stashLoaded;
    this.backToOwnFiles();
    await this.saveArrangementNow();
    this.isSwitchingFolder = true;
    try {
      await this.showFolder(folder, before === undefined);
    } finally {
      this.isSwitchingFolder = false;
    }
    await this.saveArrangementNow();
  }

  private async showFolder(folder: PersistedFolderRecord, isFirstFolder: boolean): Promise<void> {
    const left = this.arrangement.get().sheets.map((sheet) => sheet.uri);
    const fileTreeLoaded = this.state.get().settings.filesOpen
      ? LazyFileTree.preload().catch(() => undefined)
      : undefined;
    const [saved] = await Promise.all([
      this.bridge.loadArrangement({ folderId: folder.folderId }),
      fileTreeLoaded,
    ]);
    this.state.patch({ folder, folderFiles: undefined, placeToShow: undefined });
    this.tree.openFolder(folder);
    this.glass.replaceDrafts(saved?.drafts ?? []);
    const unnamed = isFirstFolder ? left.filter((uri) => uri.startsWith("untitled:")) : [];
    await this.restoreArrangement(saved, undefined, unnamed);
    for (const uri of left) {
      if (!sheetAt(this.arrangement.get(), uri)) {
        this.letGoOf(uri);
      }
    }
  }

  private showSheet(uri: DocumentUri): void {
    const sheet: Sheet = sheetAt(this.arrangement.get(), uri) ?? {
      uri,
      view: firstViewOf(uri),
      stashed: false,
    };
    this.rearrange(showInstead(this.arrangement.get(), sheet, this.mustKeep));
    this.stage.showWindow(uri);
  }

  private fileShown(uri: DocumentUri, target: JumpTarget | undefined): void {
    this.showSheet(uri);
    if (target?.line !== undefined && sheetAt(this.arrangement.get(), uri)?.view === "preview") {
      this.changeView(uri, "text");
    }
  }

  private fileClosed(uri: DocumentUri): void {
    if (sheetAt(this.arrangement.get(), uri)) {
      this.loseSheet(uri);
    } else {
      this.forget(uri);
    }
  }

  private loseSheet(uri: DocumentUri): void {
    const before = this.arrangement.get();
    this.apply({ arrangement: closeSheet(before, uri), closed: [] });
    this.forget(uri);
    this.followIfLeft(before, uri);
  }

  private followIfLeft({ shown }: Arrangement, uri: DocumentUri): void {
    if (shown.includes(uri) || this.arrangement.get().sheets.length === 0) {
      this.followWindow();
    }
  }

  private forget(uri: DocumentUri): void {
    this.find.sheetClosed(uri);
    this.session.forget(uri);
    this.savedScroll.delete(uri);
    this.forgetStatus(uri);
  }

  private letGoOf(uri: DocumentUri): void {
    this.forget(uri);
    const closing = uri.startsWith("untitled:")
      ? this.attempt(() => this.bridge.closeBuffer({ uri }))
      : !hasNoText(uri)
        ? this.bridge.leaveBuffer({ uri }).catch(() => undefined)
        : undefined;
    if (closing) {
      const done = closing.then(
        () => undefined,
        () => undefined,
      );
      this.closingInAuthority.set(uri, done);
      void done.finally(() => {
        if (this.closingInAuthority.get(uri) === done) {
          this.closingInAuthority.delete(uri);
        }
      });
    }
  }

  private fileStatusChanged(status: FileStatus): void {
    const known = this.fileStatus.get().get(status.uri);
    if (known && isSameStatus(known, status)) {
      return;
    }
    this.fileStatus.set(new Map(this.fileStatus.get()).set(status.uri, status));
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
        this.glass.agentsChanged();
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
      case "recovery_status_changed":
        this.receivedRecoveryEvent = true;
        this.state.patch({ recovery: event.recovery });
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
    const follow = (uri: DocumentUri | undefined): DocumentUri | undefined =>
      uri && uriAfterMove(uri, move);
    this.savedScroll = new Map(
      [...this.savedScroll].map(([uri, places]) => [uriAfterMove(uri, move), places]),
    );
    const movedNotLoaded = [...this.notLoadedYet].map((uri) => uriAfterMove(uri, move));
    this.notLoadedYet.clear();
    for (const uri of movedNotLoaded) {
      this.notLoadedYet.add(uri);
    }
    for (const [uri, promise] of Array.from(this.loadingStashed)) {
      const movedUri = uriAfterMove(uri, move);
      if (movedUri !== uri) {
        this.loadingStashed.delete(uri);
        this.loadingStashed.set(movedUri, promise);
      }
    }
    this.currentUri = follow(this.currentUri);
    this.previousUri = follow(this.previousUri);
    this.stashSearch.patch({ pickedUri: follow(this.stashSearch.get().pickedUri) });
    this.ownArrangement = this.ownArrangement && arrangementAfterMove(this.ownArrangement, move);
    this.earlier = this.earlier.map((earlier) => arrangementAfterMove(earlier, move));
    flushSync(() => this.arrangement.set(arrangementAfterMove(this.arrangement.get(), move)));
    this.stage.relayout();
    this.tree.entryMoved(move);
    if (isTyping) {
      this.focusActiveText();
    }
  }

  private entryDeleted(entryUri: DocumentUri): void {
    const isGone = ({ uri }: Sheet): boolean =>
      (uri === entryUri || isInFolder(uri, entryUri)) &&
      !this.notLoadedYet.has(uri) &&
      !this.fileStatus.get().get(uri)?.dirty;
    for (const { uri } of this.arrangement.get().sheets.filter(isGone)) {
      this.loseSheet(uri);
    }
    this.ownArrangement = this.ownArrangement?.sheets
      .filter(isGone)
      .reduce((own, { uri }) => closeSheet(own, uri), this.ownArrangement);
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

  private saveArrangementSoon(): void {
    if (!this.state.get().isReady) {
      return;
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.saveQueued) {
      this.saveQueued = true;
      queueMicrotask(() => {
        if (this.saveQueued) {
          void this.saveArrangementNow();
        }
      });
    }
  }

  private saveArrangementDebounced(): void {
    if (this.saveQueued || this.saveTimer !== undefined || !this.state.get().isReady) {
      return;
    }
    this.saveTimer = setTimeout(() => {
      void this.saveArrangementNow();
    }, SAVE_AFTER_MS);
  }

  async saveArrangementNow(): Promise<void> {
    this.saveQueued = false;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const { folder, isReady, authorityLost } = this.state.get();
    if (!isReady || authorityLost || this.isSwitchingFolder) {
      return;
    }
    const { sheets, shown, share, activeUri } = this.ownArrangement ?? this.arrangement.get();
    await this.bridge
      .saveArrangement({
        folderId: folder?.folderId ?? null,
        sheets,
        shown,
        share,
        activeUri,
        drafts: this.glass.state.get().drafts,
      })
      .catch(() => undefined);
  }
}
