import type { Point } from "@irudd-text/authority";
import type { DeskWindow } from "../app/desk-window.ts";
import type { FinishedDrawing, Tool } from "./glass.ts";
import { isLargeEnough, placeShape, withoutTinySteps, type MarkTool } from "./mark-geometry.ts";
import { toPanePoint, type Pane } from "./panes.ts";

const LEFT_BUTTON = 0;

export type AboutDrawing = Pick<
  FinishedDrawing,
  "sourceLines" | "blockTop" | "pageWidth" | "element" | "elementPath" | "box"
>;

export interface DrawingOptions {
  readonly desk: DeskWindow;
  readonly pane: Pane;
  readonly surface: HTMLElement;
  readonly describe?: ((points: readonly Point[]) => Promise<AboutDrawing>) | undefined;
}

function toolFor(tool: Tool, event: PointerEvent): MarkTool | undefined {
  if (event.button !== LEFT_BUTTON) {
    return undefined;
  }
  return tool === "cursor" ? (event.altKey ? "box" : undefined) : tool;
}

export function showInk(points: readonly Point[], tool: MarkTool | undefined): void {
  const ink = document.querySelector<SVGPathElement>("path[data-live-ink]");
  const bounds = ink?.ownerSVGElement?.getBoundingClientRect();
  if (!ink || !bounds) {
    return;
  }
  const shown = points.map((point) => ({ x: point.x - bounds.left, y: point.y - bounds.top }));
  const isShown = tool !== undefined && shown.length > 1;
  ink.setAttribute("d", isShown ? placeShape(tool, shown).path : "");
  ink.setAttribute("data-kind", tool ?? "");
}

export function bindDrawing(options: DrawingOptions): () => void {
  const { desk, pane, surface, describe } = options;
  let drawing: { readonly tool: MarkTool; readonly pointerId: number } | undefined;
  let clientPoints: Point[] = [];

  const startsOnMark = (event: Event): boolean =>
    (event.target as Element).closest("[data-mark-part]") !== null;

  const onPointerDown = (event: PointerEvent): void => {
    const tool = toolFor(desk.glass.state.get().tool, event);
    if (!tool || !desk.canMark || startsOnMark(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    drawing = { tool, pointerId: event.pointerId };
    clientPoints = [{ x: event.clientX, y: event.clientY }];
    surface.setPointerCapture(event.pointerId);
  };

  const onMouseDown = (event: MouseEvent): void => {
    if (drawing) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!drawing || event.pointerId !== drawing.pointerId) {
      return;
    }
    const point = { x: event.clientX, y: event.clientY };
    clientPoints = drawing.tool === "line" ? [...clientPoints, point] : [clientPoints[0]!, point];
    showInk(clientPoints, drawing.tool);
  };

  const onPointerEnd = (event: PointerEvent): void => {
    if (!drawing || event.pointerId !== drawing.pointerId) {
      return;
    }
    const { tool } = drawing;
    drawing = undefined;
    showInk([], undefined);
    surface.releasePointerCapture(event.pointerId);
    if (event.type === "pointerup" && isLargeEnough(tool, clientPoints)) {
      void finish(tool, withoutTinySteps(clientPoints));
    }
  };

  const finish = async (tool: MarkTool, drawn: readonly Point[]): Promise<void> => {
    const points = drawn.map((point) => toPanePoint(pane, point.x, point.y));
    const end = drawn.at(-1)!;
    const under = tool === "arrow" ? desk.panes.under(end.x, end.y) : undefined;
    const headGrid = under?.space === "text" && under.uri !== pane.uri ? under.grid() : undefined;
    const about = describe ? await describe(points) : {};
    desk.glass.finishDrawing({
      uri: pane.uri,
      space: pane.space,
      tool,
      points,
      grid: pane.grid(),
      ...about,
      arrowHead:
        under && headGrid
          ? { uri: under.uri, grid: headGrid, point: toPanePoint(under, end.x, end.y) }
          : undefined,
    });
  };

  surface.addEventListener("pointerdown", onPointerDown, true);
  surface.addEventListener("mousedown", onMouseDown, true);
  surface.addEventListener("pointermove", onPointerMove);
  surface.addEventListener("pointerup", onPointerEnd);
  surface.addEventListener("pointercancel", onPointerEnd);
  return () => {
    if (drawing) {
      showInk([], undefined);
    }
    surface.removeEventListener("pointerdown", onPointerDown, true);
    surface.removeEventListener("mousedown", onMouseDown, true);
    surface.removeEventListener("pointermove", onPointerMove);
    surface.removeEventListener("pointerup", onPointerEnd);
    surface.removeEventListener("pointercancel", onPointerEnd);
  };
}
