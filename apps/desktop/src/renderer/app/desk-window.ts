import type {
  AgentPresence,
  Anchor,
  AuthorityEvent,
  FileOfferedByAgent,
  PersistedFolderRecord,
  Scene,
  SheetView,
  Strip,
  WindowSettings,
} from "@irudd-text/authority";
import type { ChangeSet, DocumentUri } from "@irudd-text/core";
import { flushSync } from "react-dom";
import type { DesktopBridge, MenuAction } from "../../ipc.contract.ts";
import { firstViewOf, hasNoText, uriInFolder } from "../files/file-names.ts";
import { FindInSheet } from "../find/find-in-sheet.ts";
import { Glass, questionTouches } from "../glass/glass.ts";
import { boxAround } from "../glass/mark-geometry.ts";
import { Panes } from "../glass/panes.ts";
import { sceneFollowing, sceneTouches } from "../glass/scenes.ts";
import { DesktopSession } from "../session/desktop-session.ts";
import type { FileStatus, JumpTarget } from "../session/open-file.ts";
import { TextSurfaces } from "../session/text-surfaces.ts";
import { Store } from "../shared/store.ts";
import { Stage } from "../strip/stage.ts";
import { widthOfText, widthSideBySide, type SheetContent } from "../strip/strip-layout.ts";
import {
  EMPTY_STRIP,
  activate,
  addSheet,
  closeSheet,
  keep,
  moveSheet,
  setView,
  sheetAt,
  showLoose,
  type Sheet,
  type StripState,
} from "../strip/strip-model.ts";
import { areasOfMarks } from "./mark-areas.ts";

const SAVE_STRIP_AFTER_MS = 400;
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const MOST_FILES_LISTED = 20_000;
const MOST_SCENES_OFFERED = 10;
const FIRST_SETTINGS: WindowSettings = { textSize: 14, calmMotion: false, filesOpen: true };

export type DrawerPage = "agent" | "unsaved" | "folders" | "settings" | "keys";
export type FinderPage = "files" | "text";

export interface DeskState {
  readonly isReady: boolean;
  readonly folder: PersistedFolderRecord | undefined;
  readonly recentFolders: readonly PersistedFolderRecord[];
  readonly files: readonly string[];
  readonly settings: WindowSettings;
  readonly presence: AgentPresence;
  readonly scenes: readonly Scene[];
  readonly shownScene: Scene | undefined;
  readonly offeredFile: FileOfferedByAgent | undefined;
  readonly offeredFolder: PersistedFolderRecord | undefined;
  readonly drawerPage: DrawerPage | undefined;
  readonly finderPage: FinderPage | undefined;
  readonly closingUri: DocumentUri | undefined;
  readonly linkToConfirm: string | undefined;
  readonly openReplyId: string | undefined;
  readonly problem: string | undefined;
  readonly authorityLost: boolean;
}

export class DeskWindow {
  readonly bridge: DesktopBridge;
  readonly state = new Store<DeskState>({
    isReady: false,
    folder: undefined,
    recentFolders: [],
    files: [],
    settings: FIRST_SETTINGS,
    presence: { agents: [] },
    scenes: [],
    shownScene: undefined,
    offeredFile: undefined,
    offeredFolder: undefined,
    drawerPage: undefined,
    finderPage: undefined,
    closingUri: undefined,
    linkToConfirm: undefined,
    openReplyId: undefined,
    problem: undefined,
    authorityLost: false,
  });
  readonly strip = new Store<StripState>(EMPTY_STRIP);
  readonly fileStatus = new Store<ReadonlyMap<DocumentUri, FileStatus>>(new Map());
  readonly panes = new Panes();
  readonly surfaces: TextSurfaces;
  readonly glass: Glass;
  readonly stage: Stage;
  readonly session: DesktopSession;
  readonly find: FindInSheet;
  private ownStrip: StripState | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private isSwitchingFolder = false;
  private lastFolderSwitch: Promise<void> = Promise.resolve();
  private wantedFolderId: string | undefined;
  private placeOfSavedFile: number | undefined;

  constructor(bridge: DesktopBridge, takeMenuAction: (action: MenuAction) => void) {
    this.bridge = bridge;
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
      isCalm: () => this.state.get().settings.calmMotion,
      onCameraRested: () => this.saveStripSoon(),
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
    this.session = new DesktopSession({
      bridge,
      mountSurface: this.surfaces.mount,
      onStatusChange: (status) => {
        this.state.patch({ authorityLost: status.authorityDisconnected });
      },
      onFileStatusChange: (status) => this.fileStatusChanged(status),
      onFileShown: (uri, target) => this.fileShown(uri, target),
      onFileClosed: (uri) => this.fileClosed(uri),
      onOtherEvent: (event) => this.handleEvent(event),
      takeMenuAction,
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
    const desk = await this.bridge.loadDesk({});
    const folder = desk.folder ?? undefined;
    const settings = desk.settings ?? FIRST_SETTINGS;
    this.surfaces.setTextSize(settings.textSize);
    this.state.patch({
      settings,
      folder,
      recentFolders: desk.recentFolders,
      scenes: desk.scenes,
      presence: desk.presence,
    });
    this.glass.load(desk.strip?.drafts ?? [], desk.questions);
    const { activeUri, buffers } = await this.bridge.getEditorState({});
    const unnamed = buffers
      .map((buffer) => buffer.uri)
      .filter((uri) => uri.startsWith("untitled:"));
    await this.restoreStrip(desk.strip, activeUri, unnamed);
    this.state.patch({ isReady: true });
    await this.listFiles();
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
      this.showSheet(uri, "preview");
      this.session.makeActive(undefined);
      return Promise.resolve();
    }
    if (this.session.fileAt(uri) || uri.startsWith("untitled:")) {
      return this.session.mountBuffer(uri, target);
    }
    return this.openPath(uri, target);
  }

  openFileDialog(): Promise<void> {
    return this.attempt(() => this.bridge.openFileDialog());
  }

  createFile(): Promise<void> {
    return this.attempt(() => this.bridge.createUntitled({}));
  }

  async openFolderDialog(): Promise<void> {
    await this.attempt(async () => {
      const folder = await this.bridge.openFolderDialog();
      if (folder) {
        await this.switchToFolder(folder);
      }
    });
  }

  async openFolder(folder: PersistedFolderRecord): Promise<void> {
    await this.attempt(async () => {
      await this.switchToFolder(await this.bridge.openFolder({ path: folder.rootPath }));
    });
  }

  async listFiles(): Promise<void> {
    const { folder } = this.state.get();
    if (folder) {
      const files = await this.bridge
        .listFolderFiles({ path: folder.rootPath, limit: MOST_FILES_LISTED })
        .catch(() => undefined);
      if (files && this.state.get().folder?.folderId === folder.folderId) {
        this.state.patch({ files: files.toSorted(byName.compare) });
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

  focusText(uri: DocumentUri): void {
    this.surfaces.at(uri)?.surface.focus();
  }

  keepSheet(uri: DocumentUri): void {
    this.strip.set(keep(this.strip.get(), uri));
  }

  moveSheetBy(uri: DocumentUri, step: number): void {
    const strip = this.strip.get();
    const index = strip.sheets.findIndex((sheet) => sheet.uri === uri);
    this.strip.set(moveSheet(strip, uri, index + step));
    this.stage.relayout();
    this.stage.show(uri);
  }

  fitSheetToText(uri: DocumentUri): void {
    const longestLine = this.surfaces.measureLongestLine(uri);
    if (longestLine !== undefined) {
      this.stage.setTextWidth(uri, widthOfText(longestLine, this.surfaces.columnWidth));
    }
  }

  changeView(uri: DocumentUri, view: SheetView): void {
    this.strip.set(setView(this.strip.get(), uri, view));
    if (this.stage.view.get().readingUri === uri) {
      this.stage.readingViewChanged();
    } else {
      this.stage.show(uri);
    }
  }

  toggleRead(uri: DocumentUri | undefined = this.strip.get().activeUri): void {
    if (uri === undefined) {
      return;
    }
    if (this.stage.view.get().readingUri === uri) {
      this.stage.stopReading();
      return;
    }
    this.activateSheet(uri);
    this.stage.read(uri);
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
    const file = this.session.fileAt(uri);
    this.state.patch({ closingUri: undefined });
    const savedUri = await file?.save();
    if (savedUri !== undefined && this.fileStatus.get().get(savedUri)?.dirty !== true) {
      this.requestClose(savedUri);
    }
  }

  throwAway(uri: DocumentUri): Promise<void> {
    this.state.patch({ closingUri: undefined });
    this.removeSheet(uri);
    return this.attempt(() => this.bridge.closeBuffer({ uri }));
  }

  async save(uri: DocumentUri | undefined = this.strip.get().activeUri): Promise<void> {
    if (uri === undefined) {
      return;
    }
    const place = this.strip.get().sheets.findIndex((sheet) => sheet.uri === uri);
    this.placeOfSavedFile = uri.startsWith("untitled:") ? place : undefined;
    await this.session.fileAt(uri)?.save();
    this.placeOfSavedFile = undefined;
    const status = this.fileStatus.get().get(uri);
    if (status?.dirty && status.message && !status.hasDiskConflict) {
      this.reportProblem(status.message);
    }
  }

  changeSettings(change: Partial<WindowSettings>): void {
    const settings = { ...this.state.get().settings, ...change };
    this.state.patch({ settings });
    if (change.textSize !== undefined) {
      this.surfaces.setTextSize(change.textSize);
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
      .map((sheet) => ({ uri: sheet.place.uri, view: "text", loose: false }));
    flushSync(() => {
      this.state.patch({ shownScene: scene });
      this.stage.stopReading();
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
      this.showStrip(own);
    }
  }

  keepScene(): void {
    const own = this.ownStrip ?? EMPTY_STRIP;
    const added = this.strip
      .get()
      .sheets.filter((sheet) => !sheetAt(own, sheet.uri))
      .map((sheet) => ({ ...sheet, loose: false }));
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
        const mark =
          question.marks.find((asked) => asked.markId === answer.markId) ?? question.marks[0];
        const uri = answer.place?.uri ?? mark?.uri;
        this.state.patch({ openReplyId: uri === undefined ? question.questionId : undefined });
        this.goToPlace(uri, answer.place?.anchor ?? mark?.anchor, true);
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
        this.stage.showNotesOf(uri);
      } else {
        this.stage.showUpClose(uri);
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

  selectedLine(): string {
    const { text } = this.surfaces.at(this.strip.get().activeUri)?.surface.selectedText ?? {
      text: "",
    };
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

  private contentOf(sheet: Sheet): SheetContent {
    const text = this.surfaces.at(sheet.uri);
    const { questions } = this.glass.state.get();
    const { shownScene } = this.state.get();
    return {
      view: sheet.view,
      textWidth: sheet.textWidth,
      longestLine: text?.longestLine ?? 0,
      columnWidth: this.surfaces.columnWidth,
      lineCount: text?.grid().text.lines ?? 0,
      hasNotes:
        shownScene === undefined &&
        questions.some(
          (question) => question.answers.length > 0 && questionTouches(question, sheet.uri),
        ),
      widest:
        shownScene && widthSideBySide(shownScene.sheets.length, this.stage.view.get().window.width),
    };
  }

  private async restoreStrip(
    saved: Strip | null,
    activeUri: DocumentUri | undefined,
    unnamed: readonly DocumentUri[],
  ): Promise<void> {
    const found = await Promise.all(
      (saved?.sheets ?? []).map(async (sheet) => ((await this.canOpen(sheet.uri)) ? [sheet] : [])),
    );
    const sheets = found.flat();
    const forgotten = unnamed
      .filter((uri) => !sheets.some((sheet) => sheet.uri === uri))
      .map((uri): Sheet => ({ uri, view: "text", loose: false }));
    const strip = { sheets: [...sheets, ...forgotten], activeUri: saved?.activeUri };
    const active = (sheetAt(strip, strip.activeUri) ?? strip.sheets[0])?.uri;
    flushSync(() => this.strip.set({ ...strip, activeUri: active }));
    await this.loadShownFiles();
    this.stage.startAt(active, saved?.zoom ?? 1);
    if (activeUri !== undefined && !activeUri.startsWith("untitled:")) {
      await this.session.mountBuffer(activeUri);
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
    const switched = this.lastFolderSwitch.then(() => this.switchIfStillWanted(folder));
    this.lastFolderSwitch = switched.catch(() => undefined);
    return switched;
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
    await this.listFiles();
  }

  private async showFolder(folder: PersistedFolderRecord, isFirstFolder: boolean): Promise<void> {
    const left = this.strip.get().sheets.map((sheet) => sheet.uri);
    const saved = await this.bridge.loadStrip({ folderId: folder.folderId });
    this.stage.stopReading();
    this.state.patch({ folder, files: [], offeredFolder: undefined });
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
    const isNew = sheetAt(this.strip.get(), uri) === undefined;
    const goesToLine = target?.line !== undefined;
    this.showSheet(uri, goesToLine ? "text" : firstViewOf(uri));
    if (goesToLine && sheetAt(this.strip.get(), uri)?.view === "preview") {
      flushSync(() => this.strip.set(setView(this.strip.get(), uri, "text")));
      this.stage.show(uri);
    }
    if (!isNew) {
      return;
    }
    if (this.placeOfSavedFile !== undefined) {
      this.strip.set(moveSheet(keep(this.strip.get(), uri), uri, this.placeOfSavedFile));
      this.placeOfSavedFile = undefined;
      this.stage.relayout();
      this.stage.show(uri);
    }
  }

  private fileClosed(uri: DocumentUri): void {
    this.forgetStatus(uri);
    if (sheetAt(this.strip.get(), uri)) {
      this.strip.set(closeSheet(this.strip.get(), uri));
      this.stage.relayout();
      this.session.makeActive(this.strip.get().activeUri);
    }
  }

  private removeSheet(uri: DocumentUri): void {
    if (this.stage.view.get().readingUri === uri) {
      this.stage.stopReading();
    }
    const wasActive = this.strip.get().activeUri === uri;
    flushSync(() => this.strip.set(closeSheet(this.strip.get(), uri)));
    this.stage.relayout();
    this.session.forget(uri);
    this.forgetStatus(uri);
    const { activeUri } = this.strip.get();
    if (wasActive && activeUri !== undefined) {
      this.goTo(activeUri);
      this.focusText(activeUri);
    }
  }

  private letGoOf(uri: DocumentUri): void {
    if (!hasNoText(uri)) {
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
      case "file_offered":
        this.fileOffered(event.file);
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
      case "scene_offered":
        this.state.patch({
          scenes: [...this.state.get().scenes, event.scene].slice(-MOST_SCENES_OFFERED),
        });
        return;
      case "scene_removed":
        this.state.patch({
          scenes: this.state.get().scenes.filter((scene) => scene.sceneId !== event.sceneId),
        });
        return;
      default:
    }
  }

  private scenesFollow(uri: DocumentUri, change: ChangeSet | undefined): void {
    const { scenes, shownScene } = this.state.get();
    if (change && scenes.some((scene) => sceneTouches(scene, uri))) {
      this.state.patch({
        scenes: scenes.map((scene) => sceneFollowing(scene, uri, change)),
        shownScene: shownScene && sceneFollowing(shownScene, uri, change),
      });
    }
  }

  private folderOpened(folder: PersistedFolderRecord): void {
    const { recentFolders, folder: current } = this.state.get();
    this.state.patch({
      recentFolders: [
        folder,
        ...recentFolders.filter((known) => known.folderId !== folder.folderId),
      ],
    });
    if (current === undefined) {
      void this.attempt(() => this.switchToFolder(folder));
    } else if (current.folderId !== folder.folderId) {
      this.state.patch({ offeredFolder: folder });
    }
  }

  private fileOffered(file: FileOfferedByAgent): void {
    const { sheets, activeUri } = this.strip.get();
    if (sheets.length === 0) {
      void this.openUri(file.uri, { line: file.line });
    } else if (activeUri !== file.uri) {
      this.state.patch({ offeredFile: file });
    }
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
        zoom: this.stage.isReading ? 1 : this.stage.currentZoom,
        drafts: this.glass.state.get().drafts,
      })
      .catch(() => undefined);
  }
}
