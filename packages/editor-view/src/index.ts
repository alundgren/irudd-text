export {
  codeUnitStepAt,
  snapToCodePointBoundary,
  stepBackwardCodePoint,
  stepForwardCodePoint,
} from "./code-point.ts";
export {
  computeEditWindow,
  selectionFitsInWindow,
  shouldRecenterWindow,
  toDocumentOffset,
  toWindowOffset,
  type EditContextWindow,
} from "./edit-window.ts";
export {
  EditorController,
  type EditorControllerOptions,
  type IncomingCommit,
} from "./editor-controller.ts";
export {
  EditorSurface,
  type EditorSurfaceOptions,
  type TextDescription,
} from "./surface/editor-surface.ts";
export { languageForName } from "./syntax/languages.ts";
export { SyntaxLines } from "./syntax/line-states.ts";
export { TOKEN_KINDS, type Language, type Token, type TokenKind } from "./syntax/tokens.ts";
export { gutterColumnsFor } from "./viewport/gutter.ts";
export { drawTextPicture, type TextPictureOptions } from "./viewport/far-picture.ts";
export type { FoundText, TextSpan } from "./viewport/highlights.ts";
export { computeRevealScrollLeft } from "./viewport/horizontal-reveal.ts";
export { drawnScaleOf } from "./viewport/text-geometry.ts";
export { PooledLineRenderer } from "./viewport/line-pool.ts";
export { computeVisibleLineRange, type VisibleLineRange } from "./viewport/visible-range.ts";
