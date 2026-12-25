import type { WindowAction, WindowOutcome, WindowRequest } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { fileNameOf, hasNoText } from "../shared/file-names.ts";
import { boxAround, type TextGrid } from "../glass/mark-geometry.ts";
import type { Walk } from "../walk/walk.ts";
import { isWalk, possibleView } from "../shared/file-names.ts";
import { MOST_SHOWN, sheetAt, stashOf } from "../sheets/arrangement.ts";
import { leaveCloseUp, showCloseUp } from "./close-up.ts";
import type { DeskWindow } from "./desk-window.ts";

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

async function show(desk: DeskWindow, { uri, at }: ActionOf<"show">): Promise<void> {
  if (hasNoText(uri)) {
    await desk.openUri(uri);
  } else if (!sheetAt(desk.arrangement.get(), uri)) {
    throw new Error(`${uri} is not open. Open it with editor_open.`);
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

function stash(desk: DeskWindow, { isOpen, words }: ActionOf<"stash">): void {
  if (!isOpen) {
    desk.leaveStash();
    return;
  }
  desk.openStash();
  desk.searchStash(words ?? "");
}

function mark(desk: DeskWindow, { uri, words, ...lines }: ActionOf<"mark">): void {
  const grid = requireText(desk, uri);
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

async function requireWalk(desk: DeskWindow, uri: DocumentUri): Promise<Walk> {
  if (!isWalk(uri)) {
    throw new Error(`${uri} is not a walk. Walks are files whose name ends with .walk.json.`);
  }
  if (!desk.walks.readingOf(uri)) {
    await desk.openUri(uri);
    await desk.textReady(uri);
  }
  const reading = desk.walks.readingOf(uri);
  if (!reading?.walk) {
    throw new Error(
      `The walk cannot be played: ${reading?.problems?.join("; ") ?? "it has no text"}`,
    );
  }
  if (!desk.arrangement.get().shown.includes(uri) || desk.stage.isStashOpen) {
    desk.goTo(uri);
  }
  if (sheetAt(desk.arrangement.get(), uri)?.view === "text") {
    desk.changeView(uri, "preview");
  }
  return reading.walk;
}

async function walk(
  desk: DeskWindow,
  { uri, step, everyStep, watch, stopWatching }: ActionOf<"walk">,
): Promise<void> {
  const { steps } = await requireWalk(desk, uri);
  const { walks } = desk;
  if (step !== undefined) {
    if (!steps.some(({ id }) => id === step)) {
      const ids = steps.map(({ id }) => id).join(", ");
      throw new Error(`The walk has no step "${step}". It has: ${ids}.`);
    }
    walks.go(uri, step);
  }
  if (everyStep !== undefined) {
    walks.showSmall(uri, everyStep);
  }
  if (watch !== undefined) {
    walks.watch(uri, watch);
  }
  if (stopWatching !== undefined) {
    walks.stopWatching(uri, stopWatching);
  }
  await walks.showCode(uri);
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
  change_view: (desk, { uri, view }) => {
    requireSheet(desk, uri);
    if (possibleView(uri, view) !== view) {
      throw new Error(`${uri} is a walk. The window only shows its preview.`);
    }
    desk.changeView(uri, view);
  },
  share_window: shareWindow,
  put_away: putAway,
  move_in_stash: moveInStash,
  walk,
  undo_arranging: (desk) => desk.undoArranging(),
  stash,
  close_up: (desk, { uri, zoom = 1, middle }) => {
    if (uri === null) {
      leaveCloseUp(desk);
      return;
    }
    requireSheet(desk, uri);
    showCloseUp(desk, uri);
    desk.stage.zoomCloseUpTo(zoom, middle);
  },
  move_message_box: (desk, { to }) => desk.messagePlace.set(to),
  select: (desk, { uri, ...range }) => {
    const span = spanOf(requireText(desk, uri), range);
    desk.goTo(uri);
    desk.surfaces.at(uri)?.surface.select(span);
    desk.surfaces.at(uri)?.surface.reveal(span.from);
  },
  find: (desk, { uri, text }) => {
    if (text === null) {
      desk.find.close();
      return;
    }
    requireText(desk, uri);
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
  change_settings: (desk, { settings }) => desk.changeSettings(settings),
  drawer: (desk, { page }) => desk.state.patch({ drawerPage: page ?? undefined }),
  finder: (desk, { page }) => desk.state.patch({ finderPage: page ?? undefined }),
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

async function takePicture(desk: DeskWindow): Promise<WindowOutcome> {
  await Promise.race([desk.stage.whenStill(), afterTooLongWithoutDrawing()]);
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
