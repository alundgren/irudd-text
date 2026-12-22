import type { DocumentUri } from "@irudd-text/core";
import type { PictureArea } from "../../ipc.contract.ts";
import type { Panes } from "../glass/panes.ts";

const SMALLEST_AREA = 40;

function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

export async function areasOfMarks(
  panes: Panes,
  uris: ReadonlySet<DocumentUri>,
): Promise<readonly PictureArea[]> {
  await nextPaint();
  const viewport = document.querySelector("[data-strip]")?.getBoundingClientRect();
  if (!viewport) {
    return [];
  }
  return [...uris].flatMap((uri) => {
    const sheet = (panes.at(uri, "text") ?? panes.at(uri, "page"))?.element.closest("[data-sheet]");
    const bounds = sheet?.getBoundingClientRect();
    if (!bounds) {
      return [];
    }
    const left = Math.max(bounds.left, viewport.left);
    const top = Math.max(bounds.top, viewport.top);
    const width = Math.min(bounds.right, viewport.right) - left;
    const height = Math.min(bounds.bottom, viewport.bottom) - top;
    return width > SMALLEST_AREA && height > SMALLEST_AREA
      ? [{ x: left, y: top, width, height }]
      : [];
  });
}
