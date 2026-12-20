export {
  EditorController,
  type EditorControllerOptions,
  type IncomingCommit,
} from "./controller.ts";
export {
  computeEditWindow,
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
