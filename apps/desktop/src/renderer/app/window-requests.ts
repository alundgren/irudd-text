import type { WindowAction, WindowOutcome, WindowRequest } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { fileNameOf, hasNoText } from "../shared/file-names.ts";
import { boxAround, type TextGrid } from "../glass/mark-geometry.ts";
import { indexOfPlace, placesOf, sheetAt, type DropTarget } from "../strip/strip-model.ts";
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
  if (!sheetAt(desk.strip.get(), uri)) {
    throw new Error(`${uri} is not on the strip. Open it first.`);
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

async function show(desk: DeskWindow, uri: DocumentUri): Promise<void> {
  if (sheetAt(desk.strip.get(), uri)) {
    desk.goTo(uri);
  } else if (hasNoText(uri)) {
    await desk.openUri(uri);
  } else {
    throw new Error(`${uri} is not on the strip. Open it with editor_open.`);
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
  if (sheetAt(desk.strip.get(), uri)) {
    throw new Error(`${name} could not be saved, so it is still open.`);
  }
}

function arrange(desk: DeskWindow, uri: DocumentUri, target: DropTarget): void {
  desk.arrangeSheet(uri, target);
  desk.stage.relayout();
  if (!desk.stage.isOverview) {
    desk.stage.show(uri);
  }
}

function move(desk: DeskWindow, { uri, after }: ActionOf<"move">): void {
  requireSheet(desk, uri);
  if (after !== null) {
    requireSheet(desk, after);
  }
  const places = placesOf(desk.strip.get().sheets);
  const index = after === null ? 0 : indexOfPlace(places, after) + 1;
  arrange(desk, uri, { kind: "between", index });
}

function putBeside(desk: DeskWindow, { uri, beside, side, share }: ActionOf<"put_beside">): void {
  requireSheet(desk, uri);
  requireSheet(desk, beside);
  arrange(desk, uri, { kind: "beside", uri: beside, side });
  const [left, right] = side === "left" ? [uri, beside] : [beside, uri];
  const { sheets } = desk.strip.get();
  const index = sheets.findIndex((sheet) => sheet.uri === left);
  if (sheets[index]?.shareWithNext === undefined || sheets[index + 1]?.uri !== right) {
    throw new Error(`${fileNameOf(beside)} already shares the window with another file.`);
  }
  if (share !== undefined) {
    desk.resizeSheet(left, { share: side === "left" ? share : 1 - share });
    desk.stage.relayout();
  }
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

type ActionRunners = {
  readonly [Kind in WindowAction["kind"]]: (
    desk: DeskWindow,
    action: ActionOf<Kind>,
  ) => void | Promise<void>;
};

const RUNNERS: ActionRunners = {
  show: (desk, { uri }) => show(desk, uri),
  close,
  keep: (desk, { uri }) => {
    requireSheet(desk, uri);
    desk.keepSheet(uri);
  },
  change_view: (desk, { uri, view }) => {
    requireSheet(desk, uri);
    desk.changeView(uri, view);
  },
  move,
  put_beside: putBeside,
  change_width: (desk, { uri, width }) => {
    requireSheet(desk, uri);
    desk.resizeSheet(uri, { width });
    desk.stage.relayout();
  },
  undo_arranging: (desk) => desk.undoArranging(),
  overview: (desk, { isShown }) => (isShown ? desk.showOverview() : desk.leaveOverview()),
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
  leave_shown_strip: (desk, { keepsFiles }) => {
    if (!desk.state.get().shownScene) {
      throw new Error("The window already shows the user's own strip.");
    }
    if (keepsFiles) {
      desk.keepScene();
    } else {
      desk.backToOwnStrip();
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
