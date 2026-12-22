import type { DocumentUri } from "@irudd-text/core";
import type { DeskWindow } from "../app/desk-window.ts";
import type { Pane } from "../glass/panes.ts";

const LEADING_EVENTS = ["pointerenter", "wheel", "focusin"] as const;

export function scrollTogether(desk: DeskWindow, uri: DocumentUri): () => void {
  const text = desk.panes.at(uri, "text");
  const page = desk.panes.at(uri, "page");
  if (!text || !page) {
    return () => undefined;
  }
  let leader: Pane = text;
  const follow = (from: Pane, to: Pane) => (): void => {
    const line = leader === from ? from.lineAtTop() : undefined;
    const top = line === undefined ? undefined : to.topOfLine(line);
    if (top !== undefined) {
      to.scrollTo(top);
    }
  };
  const bind = (pane: Pane, other: Pane): (() => void) => {
    const lead = (): void => {
      leader = pane;
    };
    const onScroll = follow(pane, other);
    for (const name of LEADING_EVENTS) {
      pane.element.addEventListener(name, lead, { passive: true });
    }
    pane.element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      for (const name of LEADING_EVENTS) {
        pane.element.removeEventListener(name, lead);
      }
      pane.element.removeEventListener("scroll", onScroll);
    };
  };
  const stopText = bind(text, page);
  const stopPage = bind(page, text);
  follow(text, page)();
  return () => {
    stopText();
    stopPage();
  };
}
