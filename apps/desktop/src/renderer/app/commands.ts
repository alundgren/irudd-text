import type { MenuAction } from "../../ipc.contract.ts";
import { neighbourOf } from "../strip/strip-model.ts";
import { leaveCloseUp, toggleCloseUp, toggleFileList } from "./close-up.ts";
import type { DeskWindow } from "./desk-window.ts";

const FIELD_ACTIONS: ReadonlySet<MenuAction> = new Set(["undo", "redo", "selectAll"]);

function belongsToField(action: MenuAction): boolean {
  const focused = document.activeElement;
  return (
    FIELD_ACTIONS.has(action) &&
    (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
  );
}

function find(desk: DeskWindow): void {
  const { activeUri } = desk.strip.get();
  if (activeUri !== undefined && desk.showText(activeUri)) {
    desk.find.open(activeUri);
  }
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
  undo: (desk) => void (desk.stage.isOverview ? desk.undoArranging() : desk.session.undo()),
  redo: (desk) => {
    if (!desk.stage.isOverview) {
      void desk.session.redo();
    }
  },
  selectAll: (desk) => desk.session.selectAll(),
  find,
  findInFolder: (desk) => desk.state.patch({ finderPage: "text" }),
  goToFile: (desk) => desk.state.patch({ finderPage: "files" }),
  toggleFiles: toggleFileList,
  toggleDrawer: (desk) => desk.toggleDrawer(),
  sendMarks: (desk) => void desk.glass.send(),
  markSelection: (desk) => desk.markSelection(),
  overview: (desk) => desk.showOverview(),
  normalView: (desk) => {
    desk.stage.zoomCloseUpTo(1);
    desk.leaveOverview();
  },
  closeUp: toggleCloseUp,
  zoomIn: (desk) => {
    desk.stage.stepCloseUp(1);
    desk.leaveOverview();
  },
  zoomOut: (desk) => {
    if (desk.stage.view.get().closeUp) {
      desk.stage.stepCloseUp(-1);
    } else {
      desk.showOverview();
    }
  },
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
  if (desk.stage.putBack() || desk.stage.stopWidening(true)) {
    return true;
  }
  const { closingUri, openReplyId } = desk.state.get();
  if (closingUri !== undefined || openReplyId !== undefined) {
    desk.state.patch({ closingUri: undefined, openReplyId: undefined });
    return true;
  }
  if (desk.glass.state.get().tool !== "cursor") {
    desk.glass.choose("cursor");
    return true;
  }
  if (leaveCloseUp(desk)) {
    return true;
  }
  if (desk.stage.isOverview) {
    desk.leaveOverview();
    return true;
  }
  return false;
}
