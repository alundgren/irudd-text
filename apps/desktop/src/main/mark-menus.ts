import type { Menu } from "electron";
import { showMarkItems } from "./application-menu.ts";

export class MarkMenus {
  private readonly applicationMenu: Menu;
  private isShowing = false;

  constructor(applicationMenu: Menu) {
    this.applicationMenu = applicationMenu;
  }

  get areShown(): boolean {
    return this.isShowing;
  }

  setShown(shown: boolean): void {
    this.isShowing = shown;
    showMarkItems(this.applicationMenu, this.isShowing);
  }
}
