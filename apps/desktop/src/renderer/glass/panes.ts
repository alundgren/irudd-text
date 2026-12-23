import type { Mark, Point } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import type { PlacedMark, TextGrid } from "./mark-geometry.ts";

export interface Pane {
  readonly uri: DocumentUri;
  readonly space: Mark["space"];
  readonly element: HTMLElement;
  readonly origin: () => Point;
  readonly scrollTop: () => number;
  readonly scrollTo: (top: number) => void;
  readonly grid: () => TextGrid | undefined;
  readonly place: (mark: Mark) => PlacedMark;
  readonly topOfOffset: (offset: number) => number | undefined;
  readonly lineAtTop: () => number | undefined;
  readonly topOfLine: (line: number) => number | undefined;
  readonly contentHeight: () => number;
}

export class Panes {
  private readonly panes = new Set<Pane>();
  private readonly listeners = new Set<() => void>();

  add(pane: Pane): () => void {
    this.panes.add(pane);
    this.moved();
    return () => {
      this.panes.delete(pane);
    };
  }

  at(uri: DocumentUri, space: Mark["space"]): Pane | undefined {
    return [...this.panes].find((pane) => pane.uri === uri && pane.space === space);
  }

  under(clientX: number, clientY: number): Pane | undefined {
    const element = document.elementFromPoint(clientX, clientY);
    return element ? [...this.panes].find((pane) => pane.element.contains(element)) : undefined;
  }

  containing(clientX: number, clientY: number): Pane | undefined {
    return [...this.panes].find((pane) => {
      const { left, right, top, bottom } = pane.element.getBoundingClientRect();
      return clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
    });
  }

  onMoved(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  readonly moved = (): void => {
    for (const listener of this.listeners) {
      listener();
    }
  };
}

export function drawnScaleOf(element: HTMLElement): number {
  return element.offsetWidth > 0 ? element.getBoundingClientRect().width / element.offsetWidth : 1;
}

export function toPanePoint(pane: Pane, clientX: number, clientY: number): Point {
  const scale = drawnScaleOf(pane.element);
  const origin = pane.origin();
  return { x: (clientX - origin.x) / scale, y: (clientY - origin.y) / scale };
}

export function toClientPoint(pane: Pane, point: Point): Point {
  const scale = drawnScaleOf(pane.element);
  const origin = pane.origin();
  return { x: origin.x + point.x * scale, y: origin.y + point.y * scale };
}

export function keepInside(element: HTMLElement, point: Point): Point {
  const bounds = element.getBoundingClientRect();
  return {
    x: Math.max(bounds.left, Math.min(bounds.right, point.x)),
    y: Math.max(bounds.top, Math.min(bounds.bottom, point.y)),
  };
}
