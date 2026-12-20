export {
  EditorController,
  snapToCodePointBoundary,
  type EditorControllerOptions,
  type IncomingCommit,
} from "./controller.ts";
export {
  computeEditWindow,
  selectionFitsInWindow,
  shouldRecenterWindow,
  toDocumentOffset,
  toWindowOffset,
  type EditContextWindow,
} from "./edit-window.ts";
export { EditorSurface, type EditorSurfaceOptions } from "./editor-surface.ts";
export {
  PooledLineRenderer,
  computeVisibleLineRange,
  type VisibleLineRange,
} from "./viewport-pool.ts";
