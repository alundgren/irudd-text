import path from "node:path";
import { app } from "electron";

function iconsFolder(): string {
  return app.isPackaged
    ? path.join(app.getAppPath(), "icons")
    : path.resolve(import.meta.dirname, "../../icons");
}

export function windowIconPath(): string {
  return path.join(iconsFolder(), "icon.ico");
}

export function stayOutOfDock(): void {
  if (process.platform === "darwin") {
    app.setActivationPolicy("accessory");
  }
}

export function showIconInDock(): void {
  if (!app.isPackaged) {
    app.dock?.setIcon(path.join(iconsFolder(), "dock.png"));
  }
}
