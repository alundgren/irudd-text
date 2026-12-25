import type { PictureRegion, WindowOutcome, WindowRequest } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import type { PictureArea } from "../../ipc.contract.ts";
import { fileNameOf, hasNoText, previewKindOf } from "../shared/file-names.ts";
import { nextPaint } from "../shared/next-paint.ts";
import { sheetAt } from "../sheets/arrangement.ts";
import { isFileListShown } from "./close-up.ts";
import type { DeskWindow } from "./desk-window.ts";

const FRAME_SETTLE_TIMEOUT_MS = 1_500;

export type TakePictureRequest = Extract<WindowRequest, { readonly kind: "take_picture" }>;

export interface ViewportRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export function intersectRects(first: ViewportRect, second: ViewportRect): ViewportRect {
  return {
    left: Math.max(first.left, second.left),
    top: Math.max(first.top, second.top),
    right: Math.min(first.right, second.right),
    bottom: Math.min(first.bottom, second.bottom),
  };
}

export function clampToViewport(
  rect: ViewportRect,
  viewportWidth: number,
  viewportHeight: number,
): PictureArea | undefined {
  if (viewportWidth < 1 || viewportHeight < 1) {
    return undefined;
  }
  const clipped = intersectRects(rect, {
    left: 0,
    top: 0,
    right: viewportWidth,
    bottom: viewportHeight,
  });
  const width = clipped.right - clipped.left;
  const height = clipped.bottom - clipped.top;
  return width >= 1 && height >= 1 ? { x: clipped.left, y: clipped.top, width, height } : undefined;
}

function resolveRegion(request: TakePictureRequest): PictureRegion {
  if (request.region !== undefined) {
    return request.region;
  }
  return request.uri === undefined ? "window" : "sheet";
}

function clampElementArea(element: Element | null | undefined): PictureArea | undefined {
  if (!element) {
    return undefined;
  }
  return clampToViewport(element.getBoundingClientRect(), window.innerWidth, window.innerHeight);
}

function clampPaneArea(element: Element | null | undefined): PictureArea | undefined {
  if (!element) {
    return undefined;
  }
  const paneRect = element.getBoundingClientRect();
  const sheetBody = element.closest(".sheet-body");
  const visibleRect = sheetBody
    ? intersectRects(paneRect, sheetBody.getBoundingClientRect())
    : paneRect;
  return clampToViewport(visibleRect, window.innerWidth, window.innerHeight);
}

function findSheetElement(uri: DocumentUri): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>("[data-sheet]")].find(
    (element) => element.dataset["sheet"] === uri,
  );
}

function resolveShownUri(desk: DeskWindow, requestedUri: DocumentUri | undefined): DocumentUri {
  const { closeUp } = desk.stage.view.get();
  if (closeUp !== undefined) {
    if (requestedUri !== undefined && requestedUri !== closeUp.uri) {
      throw new Error(
        `${fileNameOf(requestedUri)} is hidden behind the close-up of ${fileNameOf(closeUp.uri)}.`,
      );
    }
    return closeUp.uri;
  }
  const arrangement = desk.arrangement.get();
  if (requestedUri !== undefined) {
    if (!sheetAt(arrangement, requestedUri)) {
      throw new Error(`${requestedUri} is not open in the window.`);
    }
    if (!arrangement.shown.includes(requestedUri)) {
      throw new Error(
        `${fileNameOf(requestedUri)} is in the stash, not currently shown in the window.`,
      );
    }
    return requestedUri;
  }
  const { activeUri, shown } = arrangement;
  const target = activeUri !== undefined && shown.includes(activeUri) ? activeUri : shown[0];
  if (target === undefined) {
    throw new Error("No file is currently shown in the window.");
  }
  return target;
}

function resolveFileListArea(desk: DeskWindow, uri: DocumentUri | undefined): PictureArea {
  if (uri !== undefined) {
    throw new Error('A file uri cannot be used with region "file_list".');
  }
  if (desk.stage.view.get().closeUp !== undefined) {
    throw new Error("The file list is hidden while a close-up preview is open.");
  }
  if (!isFileListShown(desk)) {
    throw new Error("The file list is closed. Open it first before taking a picture of it.");
  }
  const area = clampElementArea(document.querySelector("[data-file-list]"));
  if (!area) {
    throw new Error("The file list is not visible right now.");
  }
  return area;
}

function resolveEditorArea(desk: DeskWindow, uri: DocumentUri): PictureArea {
  if (desk.stage.view.get().closeUp !== undefined) {
    throw new Error("The editor pane is hidden while a close-up preview is open.");
  }
  const sheet = sheetAt(desk.arrangement.get(), uri);
  const surface = desk.surfaces.at(uri);
  if (hasNoText(uri) || (surface !== undefined && !surface.isText)) {
    throw new Error(`${fileNameOf(uri)} is not a text file, so it has no editor pane.`);
  }
  if (sheet?.view === "preview") {
    throw new Error(
      `${fileNameOf(uri)} is in preview-only view, so its editor pane is not visible.`,
    );
  }
  const area = clampPaneArea(desk.panes.at(uri, "text")?.element);
  if (!area) {
    throw new Error(`The editor pane of ${fileNameOf(uri)} is not visible right now.`);
  }
  return area;
}

function resolvePreviewArea(desk: DeskWindow, uri: DocumentUri): PictureArea {
  const sheet = sheetAt(desk.arrangement.get(), uri);
  const isCloseUp = desk.stage.view.get().closeUp?.uri === uri;
  const isPicture = hasNoText(uri);
  if (previewKindOf(uri) === undefined) {
    throw new Error(`${fileNameOf(uri)} has no preview.`);
  }
  if (!isPicture && !isCloseUp && sheet?.view === "text") {
    throw new Error(`${fileNameOf(uri)} is in text-only view, so its preview pane is not visible.`);
  }
  const area = clampPaneArea(desk.panes.at(uri, "page")?.element);
  if (!area) {
    throw new Error(`The preview pane of ${fileNameOf(uri)} is not visible right now.`);
  }
  return area;
}

function resolveSheetArea(uri: DocumentUri): PictureArea {
  const area = clampElementArea(findSheetElement(uri));
  if (!area) {
    throw new Error(`${fileNameOf(uri)} is not visible in the window right now.`);
  }
  return area;
}

function resolvePictureArea(
  desk: DeskWindow,
  request: TakePictureRequest,
): PictureArea | undefined {
  const region = resolveRegion(request);
  if (region === "window") {
    if (request.uri !== undefined) {
      throw new Error(
        'A file uri cannot be used with region "window". Use "sheet", "editor", or "preview" instead.',
      );
    }
    return undefined;
  }
  if (region === "file_list") {
    return resolveFileListArea(desk, request.uri);
  }
  if (desk.stage.isStashOpen) {
    throw new Error("The stash is open over the window. Close it first to picture a file.");
  }
  const uri = resolveShownUri(desk, request.uri);
  if (region === "editor") {
    return resolveEditorArea(desk, uri);
  }
  if (region === "preview") {
    return resolvePreviewArea(desk, uri);
  }
  return resolveSheetArea(uri);
}

async function waitForPendingFrames(): Promise<void> {
  const deadline = Date.now() + FRAME_SETTLE_TIMEOUT_MS;
  let waited = false;
  while (document.querySelector("[data-frame-loading]") !== null && Date.now() < deadline) {
    waited = true;
    await nextPaint();
  }
  if (waited) {
    await nextPaint();
  }
}

export async function takeWindowPicture(
  desk: DeskWindow,
  request: TakePictureRequest,
  settle: (work: () => Promise<void>) => Promise<void>,
): Promise<WindowOutcome> {
  await settle(async () => {
    await waitForPendingFrames();
  });
  const area = resolvePictureArea(desk, request);
  const [picturePath] = await desk.bridge.takePictures({
    ...(area === undefined ? {} : { areas: [area] }),
    maxWidth: request.maxWidth,
  });
  return { picturePath };
}
