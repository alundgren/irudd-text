const DEFAULT_OVERSCAN_LINES = 4;

export interface VisibleLineRange {
  readonly firstVisibleLine: number;
  readonly lastVisibleLine: number;
  readonly renderStartLine: number;
  readonly renderEndLine: number;
}

export function computeVisibleLineRange(options: {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly lineHeight: number;
  readonly totalLines: number;
  readonly overscanLines?: number | undefined;
}): VisibleLineRange {
  const safeLineHeight = Math.max(1, options.lineHeight);
  const overscan = options.overscanLines ?? DEFAULT_OVERSCAN_LINES;
  const firstVisibleLine = Math.max(
    1,
    Math.min(options.totalLines, Math.floor(Math.max(0, options.scrollTop) / safeLineHeight) + 1),
  );
  const visibleCount = Math.max(
    1,
    Math.ceil(Math.max(safeLineHeight, options.viewportHeight) / safeLineHeight),
  );
  const lastVisibleLine = Math.min(options.totalLines, firstVisibleLine + visibleCount - 1);
  const renderStartLine = Math.max(1, firstVisibleLine - overscan);
  const renderEndLine = Math.min(options.totalLines, lastVisibleLine + overscan);
  return { firstVisibleLine, lastVisibleLine, renderStartLine, renderEndLine };
}
