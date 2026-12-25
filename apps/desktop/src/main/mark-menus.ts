import type { AuthorityEvent } from "@irudd-text/authority";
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

  follow(event: AuthorityEvent): void {
    if (event.kind === "agent_presence") {
      this.isShowing = event.presence.canSendMarks;
      showMarkItems(this.applicationMenu, this.isShowing);
    }
  }
}
