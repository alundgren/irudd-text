import type { WindowAction, WindowOutcome, WindowRequest } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { fileNameOf, hasNoText, previewKindOf } from "../shared/file-names.ts";
import { completedLazyLoadCount, waitForPendingLazyViews } from "../shared/lazy-component.tsx";
import { boxAround, type TextGrid } from "../glass/mark-geometry.ts";
import { MOST_SHOWN, sheetAt, stashOf } from "../sheets/arrangement.ts";
import { hasCloseUp, leaveCloseUp, showCloseUp } from "./close-up.ts";
import type { DeskWindow } from "./desk-window.ts";
import {
  LazyComposer,
  LazyDrawer,
  LazyFileTree,
  LazyFindBarContent,
  LazyFinder,
  LazyMarkLayer,
  LazyPagePane,
  LazySheetViewChoice,
  LazyStashTextPreview,
} from "./lazy-views.ts";

const LONGEST_WAIT_FOR_DRAWING_MS = 4_000;
const NOT_DRAWING =
  "The window is not being drawn right now, as when the screen is locked or asleep, so there is no picture to take. editor_state still tells what it shows.";

type ActionOf<Kind extends WindowAction["kind"]> = Extract<WindowAction, { readonly kind: Kind }>;

interface TextRange {
  readonly line: number;
  readonly column?: number | undefined;
  readonly endLine?: number | undefined;
  readonly endColumn?: number | undefined;
}

function requireSheet(desk: DeskWindow, uri: DocumentUri): void {
  if (!sheetAt(desk.arrangement.get(), uri)) {
    throw new Error(`${uri} is not open. Open it first.`);
  }
}

function requireText(desk: DeskWindow, uri: DocumentUri): TextGrid {
  requireSheet(desk, uri);
  const grid = desk.surfaces.at(uri)?.grid();
  if (!grid || !desk.showText(uri)) {
    throw new Error(`${uri} has no text to show.`);
  }
  return grid;
}

function spanOf(
  { text }: TextGrid,
  range: TextRange,
): { readonly from: number; readonly to: number } {
  const offsetAt = (line: number, column: number): number => {
    if (line > text.lines) {
      throw new Error(`There is no line ${line}. The file has ${text.lines}.`);
    }
    const { from, to } = text.line(line);
    return Math.min(to, from + column - 1);
  };
  const from = offsetAt(range.line, range.column ?? 1);
  const endLine = range.endLine ?? range.line;
  const isPoint = range.endLine === undefined && range.endColumn === undefined;
  const to =
    isPoint && range.column !== undefined ? from : offsetAt(endLine, range.endColumn ?? Infinity);
  return { from: Math.min(from, to), to: Math.max(from, to) };
}

function preloadPreviewFor(uri: DocumentUri, needsPage = true): Promise<unknown> {
  const loads: Promise<unknown>[] = [];
  if (needsPage) {
    loads.push(LazyPagePane.preload());
  }
  if (previewKindOf(uri) !== undefined && !hasNoText(uri)) {
    loads.push(LazySheetViewChoice.preload());
  }
  return loads.length > 0 ? Promise.all(loads) : Promise.resolve();
}

async function show(desk: DeskWindow, { uri, at }: ActionOf<"show">): Promise<void> {
  if (hasNoText(uri)) {
    await Promise.all([LazyPagePane.preload(), desk.openUri(uri)]);
  } else if (!sheetAt(desk.arrangement.get(), uri)) {
    throw new Error(`${uri} is not open. Open it with editor_open.`);
  } else if (previewKindOf(uri) !== undefined) {
    await preloadPreviewFor(uri);
  }
  if (at === undefined) {
    desk.goTo(uri);
  } else {
    desk.arrangeSheet(uri, { kind: "window", at });
    desk.stage.showWindow(uri);
  }
}

async function close(desk: DeskWindow, { uri, unsavedText }: ActionOf<"close">): Promise<void> {
  requireSheet(desk, uri);
  if (desk.fileStatus.get().get(uri)?.dirty !== true) {
    desk.requestClose(uri);
    return;
  }
  const name = fileNameOf(uri);
  if (unsavedText === undefined) {
    throw new Error(`${name} has unsaved text. Say with unsavedText what to do with it.`);
  }
  if (unsavedText === "throw_away") {
    await desk.throwAway(uri);
    return;
  }
  if (uri.startsWith("untitled:")) {
    throw new Error("This file has no name yet. Give it one with buffer_save_as first.");
  }
  await desk.saveAndClose(uri);
  if (sheetAt(desk.arrangement.get(), uri)) {
    throw new Error(`${name} could not be saved, so it is still open.`);
  }
}

function shareWindow(desk: DeskWindow, { leftPart }: ActionOf<"share_window">): void {
  if (desk.arrangement.get().shown.length < MOST_SHOWN) {
    throw new Error("Only one file is in the window. Show another on its left or right first.");
  }
  desk.shareWindow(leftPart);
}

function putAway(desk: DeskWindow, { uri }: ActionOf<"put_away">): void {
  if (!desk.arrangement.get().shown.includes(uri)) {
    throw new Error(`${uri} is not in the window, so there is nothing to put away.`);
  }
  desk.putAway(uri);
}

function moveInStash(desk: DeskWindow, { uri, after }: ActionOf<"move_in_stash">): void {
  requireSheet(desk, uri);
  const stash = stashOf(desk.arrangement.get());
  if (!stash.includes(uri) || (after !== null && !stash.includes(after))) {
    throw new Error(`${stash.includes(uri) ? after : uri} is not in the stash.`);
  }
  const others = stash.filter((other) => other !== uri);
  desk.moveInStash(uri, others[after === null ? 0 : others.indexOf(after) + 1]);
}

async function stash(desk: DeskWindow, { isOpen, words }: ActionOf<"stash">): Promise<void> {
  if (!isOpen) {
    desk.leaveStash();
    return;
  }
  await LazyStashTextPreview.preload();
  desk.openStash();
  desk.searchStash(words ?? "");
}

function requireReceiver(desk: DeskWindow): void {
  if (!desk.canMark) {
    throw new Error("No agent that can receive marks is known. It must run in a T3 Code chat.");
  }
}

async function mark(desk: DeskWindow, { uri, words, ...lines }: ActionOf<"mark">): Promise<void> {
  requireReceiver(desk);
  const grid = requireText(desk, uri);
  await Promise.all([LazyMarkLayer.preload(), LazyComposer.preload()]);
  desk.glass.finishDrawing({
    uri,
    space: "text",
    tool: "box",
    points: boxAround(grid, spanOf(grid, lines)),
    grid,
    words,
  });
}

async function sendMarks(desk: DeskWindow, { message }: ActionOf<"send_marks">): Promise<void> {
  requireReceiver(desk);
  const { glass } = desk;
  if (message !== undefined) {
    glass.setMessage(message);
  }
  if (glass.state.get().drafts.length === 0 && glass.state.get().message.trim() === "") {
    throw new Error("There are no marks and no message to send.");
  }
  await glass.send();
  if (glass.state.get().drafts.length > 0) {
    throw new Error("The marks could not be sent.");
  }
}

type ActionRunners = {
  readonly [Kind in WindowAction["kind"]]: (
    desk: DeskWindow,
    action: ActionOf<Kind>,
  ) => void | Promise<void>;
};

const RUNNERS: ActionRunners = {
  show,
  close,
  change_view: async (desk, { uri, view }) => {
    requireSheet(desk, uri);
    await preloadPreviewFor(uri, view !== "text");
    desk.changeView(uri, view);
  },
  share_window: shareWindow,
  put_away: putAway,
  move_in_stash: moveInStash,
  undo_arranging: (desk) => desk.undoArranging(),
  stash,
  close_up: async (desk, { uri, zoom = 1, middle }) => {
    if (uri === null) {
      leaveCloseUp(desk);
      return;
    }
    requireSheet(desk, uri);
    if (hasCloseUp(uri)) {
      await preloadPreviewFor(uri);
    }
    await showCloseUp(desk, uri);
    desk.stage.zoomCloseUpTo(zoom, middle);
  },
  move_message_box: (desk, { to }) => desk.messagePlace.set(to),
  select: (desk, { uri, ...range }) => {
    const span = spanOf(requireText(desk, uri), range);
    desk.goTo(uri);
    desk.surfaces.at(uri)?.select(span);
    desk.surfaces.at(uri)?.reveal(span.from);
  },
  find: async (desk, { uri, text }) => {
    if (text === null) {
      desk.find.close();
      return;
    }
    requireText(desk, uri);
    await LazyFindBarContent.preload();
    desk.goTo(uri);
    desk.find.open(uri);
    desk.find.look(text);
  },
  mark,
  send_marks: sendMarks,
  wipe_unsent_marks: (desk) => desk.glass.wipeDrafts(),
  leave_shown_files: (desk, { keepsFiles }) => {
    if (!desk.state.get().shownScene) {
      throw new Error("The window already shows the user's own files.");
    }
    if (keepsFiles) {
      desk.keepScene();
    } else {
      desk.backToOwnFiles();
    }
  },
  change_settings: async (desk, { settings }) => {
    if (settings.filesOpen === true && desk.state.get().folder !== undefined) {
      await LazyFileTree.preload();
    }
    desk.changeSettings(settings);
  },
  drawer: async (desk, { page }) => {
    if (page !== null) {
      await LazyDrawer.preload();
    }
    desk.state.patch({ drawerPage: page ?? undefined });
  },
  finder: async (desk, { page }) => {
    if (page !== null) {
      await LazyFinder.preload();
    }
    desk.state.patch({ finderPage: page ?? undefined });
  },
};

function runAction<Kind extends WindowAction["kind"]>(
  desk: DeskWindow,
  action: ActionOf<Kind> & { readonly kind: Kind },
): void | Promise<void> {
  return RUNNERS[action.kind](desk, action);
}

function afterTooLongWithoutDrawing(): Promise<never> {
  return new Promise((_resolve, reject) => {
    setTimeout(() => reject(new Error(NOT_DRAWING)), LONGEST_WAIT_FOR_DRAWING_MS);
  });
}

async function settleForPicture(desk: DeskWindow): Promise<void> {
  for (;;) {
    await waitForPendingLazyViews();
    const before = completedLazyLoadCount();
    await desk.stage.whenStill();
    await waitForPendingLazyViews();
    if (completedLazyLoadCount() === before) {
      return;
    }
  }
}

async function takePicture(desk: DeskWindow): Promise<WindowOutcome> {
  await Promise.race([settleForPicture(desk), afterTooLongWithoutDrawing()]);
  const [picturePath] = await desk.bridge.takePictures({
    areas: [{ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }],
  });
  return { picturePath };
}

export async function runWindowRequest(
  desk: DeskWindow,
  request: WindowRequest,
): Promise<WindowOutcome> {
  if (request.kind === "take_picture") {
    return takePicture(desk);
  }
  if (request.kind === "show_in_file_list") {
    await desk.showInFileList(request.place);
  } else {
    await runAction(desk, request);
  }
  return {};
}
