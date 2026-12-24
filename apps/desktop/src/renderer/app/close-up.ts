import type { DocumentUri } from "@irudd-text/core";
import { fileNameOf, hasNoText, previewKindOf } from "../shared/file-names.ts";
import { sheetAt } from "../sheets/arrangement.ts";
import type { DeskWindow } from "./desk-window.ts";

export function hasCloseUp(uri: DocumentUri): boolean {
  return hasNoText(uri) || previewKindOf(uri) !== undefined;
}

function holdLineAtTop(desk: DeskWindow, uri: DocumentUri, line: number | undefined): void {
  if (line === undefined) {
    return;
  }
  const hold = (): void => {
    const page = desk.panes.at(uri, "page");
    const top = page?.topOfLine(line);
    if (page && top !== undefined) {
      page.scrollTo(top);
    }
  };
  const stopHolding = desk.stage.onFrame(hold);
  void desk.stage.whenStill().then(stopHolding);
}

function lineAtTop(desk: DeskWindow, uri: DocumentUri): number | undefined {
  return (desk.panes.at(uri, "page") ?? desk.panes.at(uri, "text"))?.lineAtTop();
}

export function showCloseUp(desk: DeskWindow, uri: DocumentUri): void {
  if (!sheetAt(desk.arrangement.get(), uri) || !hasCloseUp(uri)) {
    throw new Error(`${fileNameOf(uri)} has no preview to show in close-up.`);
  }
  const line = lineAtTop(desk, uri);
  desk.goTo(uri);
  desk.stage.showCloseUp(uri);
  holdLineAtTop(desk, uri, line);
  const page = desk.panes.at(uri, "page")?.element;
  (page?.querySelector("iframe") ?? page)?.focus();
}

export function leaveCloseUp(desk: DeskWindow): boolean {
  const { closeUp } = desk.stage.view.get();
  if (!closeUp) {
    return false;
  }
  const line = lineAtTop(desk, closeUp.uri);
  desk.stage.leaveCloseUp();
  holdLineAtTop(desk, closeUp.uri, line);
  desk.focusText(closeUp.uri);
  return true;
}

export function toggleCloseUp(desk: DeskWindow): void {
  const { activeUri } = desk.arrangement.get();
  if (leaveCloseUp(desk) || activeUri === undefined) {
    return;
  }
  void desk.attempt(async () => showCloseUp(desk, activeUri));
}

export function isFileListShown(desk: DeskWindow): boolean {
  return desk.state.get().settings.filesOpen && desk.stage.view.get().closeUp === undefined;
}

export function toggleFileList(desk: DeskWindow): void {
  const filesOpen = !isFileListShown(desk);
  leaveCloseUp(desk);
  desk.changeSettings({ filesOpen });
}
