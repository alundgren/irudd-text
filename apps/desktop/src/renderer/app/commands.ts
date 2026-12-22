import type { MenuAction } from "../../ipc.contract.ts";
import { previewKindOf } from "../files/file-names.ts";
import { neighbourOf, sheetAt } from "../strip/strip-model.ts";
import type { DeskWindow } from "./desk-window.ts";

const ZOOM_STEP = 1.15;
const FIELD_ACTIONS: ReadonlySet<MenuAction> = new Set(["undo", "redo", "selectAll"]);

export function belongsToField(action: MenuAction): boolean {
  const focused = document.activeElement;
  return (
    FIELD_ACTIONS.has(action) &&
    (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
  );
}

function find(desk: DeskWindow): void {
  const { activeUri } = desk.strip.get();
  const sheet = sheetAt(desk.strip.get(), activeUri);
  if (!sheet || !desk.surfaces.at(sheet.uri)) {
    return;
  }
  if (sheet.view === "preview" && previewKindOf(sheet.uri) !== undefined) {
    desk.changeView(sheet.uri, "text");
  }
  if (desk.stage.view.get().distance !== "text") {
    desk.stage.showUpClose(sheet.uri);
  }
  desk.find.open(sheet.uri);
}

function lookCloser(desk: DeskWindow): void {
  const { stage } = desk;
  if (stage.isReading) {
    stage.zoomInReading(ZOOM_STEP);
    return;
  }
  const { distance } = stage.view.get();
  if (distance === "text") {
    desk.toggleRead();
  } else {
    stage.lookFrom(distance === "overview" ? "outline" : "text");
  }
}

function lookFurther(desk: DeskWindow): void {
  const { stage } = desk;
  if (stage.isReading) {
    if (!stage.zoomInReading(1 / ZOOM_STEP)) {
      stage.stopReading();
    }
    return;
  }
  stage.lookFrom(stage.view.get().distance === "text" ? "outline" : "overview");
}

function goToNeighbour(desk: DeskWindow, step: 1 | -1): void {
  const uri = neighbourOf(desk.strip.get(), desk.strip.get().activeUri, step);
  if (uri !== undefined) {
    desk.goTo(uri);
    desk.focusText(uri);
  }
}

const COMMANDS: Readonly<Record<MenuAction, (desk: DeskWindow) => void>> = {
  new: (desk) => void desk.createFile(),
  open: (desk) => void desk.openFileDialog(),
  openFolder: (desk) => void desk.openFolderDialog(),
  save: (desk) => void desk.save(),
  close: (desk) => desk.requestClose(),
  undo: (desk) => void desk.session.undo(),
  redo: (desk) => void desk.session.redo(),
  selectAll: (desk) => desk.session.selectAll(),
  find,
  findInFolder: (desk) => desk.state.patch({ finderPage: "text" }),
  goToFile: (desk) => desk.state.patch({ finderPage: "files" }),
  toggleFiles: (desk) => desk.changeSettings({ filesOpen: !desk.state.get().settings.filesOpen }),
  toggleDrawer: (desk) =>
    desk.state.patch({ drawerPage: desk.state.get().drawerPage ? undefined : "settings" }),
  sendMarks: (desk) => void desk.glass.send(),
  markSelection: (desk) => desk.markSelection(),
  toggleRead: (desk) => desk.toggleRead(),
  zoomIn: lookCloser,
  zoomOut: lookFurther,
  nextSheet: (desk) => goToNeighbour(desk, 1),
  previousSheet: (desk) => goToNeighbour(desk, -1),
};

export function runCommand(desk: DeskWindow, action: MenuAction): void {
  if (belongsToField(action)) {
    document.execCommand(action);
    return;
  }
  COMMANDS[action](desk);
}

export function stepBack(desk: DeskWindow): boolean {
  const { closingUri, openReplyId } = desk.state.get();
  if (closingUri !== undefined || openReplyId !== undefined) {
    desk.state.patch({ closingUri: undefined, openReplyId: undefined });
    return true;
  }
  if (desk.glass.state.get().tool !== "cursor") {
    desk.glass.choose("cursor");
    return true;
  }
  if (desk.stage.isReading) {
    desk.stage.stopReading();
    return true;
  }
  return false;
}
