import path from "node:path";
import { app } from "electron";

const ICONS_FOLDER = path.resolve(import.meta.dirname, "../../icons");

export const WINDOW_ICON_PATH = path.join(ICONS_FOLDER, "icon.ico");

export function showIconInDock(): void {
  if (!app.isPackaged) {
    app.dock?.setIcon(path.join(ICONS_FOLDER, "dock.png"));
  }
}
