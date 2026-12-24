import type { MenuAction } from "../../ipc.contract.ts";
import type { DocumentUri } from "@irudd-text/core";
import { neighbourOf, sheetAt } from "../sheets/arrangement.ts";
import { leaveCloseUp, toggleCloseUp, toggleFileList } from "./close-up.ts";
import type { DeskWindow } from "./desk-window.ts";

const FIELD_ACTIONS: ReadonlySet<MenuAction> = new Set(["undo", "redo", "selectAll"]);

function belongsToField(action: MenuAction): boolean {
  const focused = document.activeElement;
  const isEmptySearch =
    focused instanceof HTMLInputElement &&
    focused.value === "" &&
    focused.closest("[data-stash-search]") !== null;
  return (
    FIELD_ACTIONS.has(action) &&
    !isEmptySearch &&
    (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
  );
}

function find(desk: DeskWindow): void {
  const { activeUri } = desk.arrangement.get();
  if (activeUri !== undefined && desk.showText(activeUri)) {
    desk.find.open(activeUri);
  }
}

function closeOne(desk: DeskWindow): void {
  const { pickedUri } = desk.stashSearch.get();
  desk.requestClose(desk.stage.isStashOpen ? pickedUri : undefined);
}

function changeActive(desk: DeskWindow, change: (uri: DocumentUri, isKept: boolean) => void): void {
  const active = sheetAt(desk.arrangement.get(), desk.arrangement.get().activeUri);
  if (active) {
    change(active.uri, active.stashed);
  }
}

function goToNeighbour(desk: DeskWindow, step: 1 | -1): void {
  const arrangement = desk.arrangement.get();
  const uri = neighbourOf(arrangement, arrangement.activeUri, step);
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
  close: closeOne,
  undo: (desk) => void (desk.stage.isStashOpen ? desk.undoArranging() : desk.session.undo()),
  redo: (desk) => {
    if (!desk.stage.isStashOpen) {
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
  stash: (desk) => (desk.stage.isStashOpen ? desk.leaveStash() : desk.openStash()),
  backToFiles: (desk) => {
    desk.stage.zoomCloseUpTo(1);
    desk.leaveStash();
  },
  keepInStash: (desk) => changeActive(desk, (uri, isKept) => desk.keepInStash(uri, !isKept)),
  putAway: (desk) => changeActive(desk, (uri) => desk.putAway(uri)),
  previousFile: (desk) => void desk.showPrevious(),
  closeUp: toggleCloseUp,
  zoomIn: (desk) => {
    desk.stage.stepCloseUp(1);
    desk.leaveStash();
  },
  zoomOut: (desk) => {
    if (desk.stage.view.get().closeUp) {
      desk.stage.stepCloseUp(-1);
    } else {
      desk.openStash();
    }
  },
  nextInStash: (desk) => goToNeighbour(desk, 1),
  previousInStash: (desk) => goToNeighbour(desk, -1),
};

export function runCommand(desk: DeskWindow, action: MenuAction): void {
  if (belongsToField(action)) {
    document.execCommand(action);
    return;
  }
  COMMANDS[action](desk);
}

function stepBackFromStash(desk: DeskWindow): boolean {
  if (!desk.stage.isStashOpen) {
    return false;
  }
  if (desk.stashSearch.get().words === "") {
    desk.leaveStash();
  } else {
    desk.searchStash("");
  }
  return true;
}

export function stepBack(desk: DeskWindow): boolean {
  if (desk.stage.putBack() || desk.stage.stopSharing(true)) {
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
  return stepBackFromStash(desk);
}
