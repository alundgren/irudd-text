export type ScrollAlignment = "nearest" | "top" | "center";

export interface ScrollTargetOptions {
  readonly rowTop: number;
  readonly rowHeight: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly topInset: number;
  readonly alignment: ScrollAlignment;
}

export function scrollTopThatShowsRow(options: ScrollTargetOptions): number {
  const { rowTop, rowHeight, scrollTop, viewportHeight, topInset, alignment } = options;
  const alignedToTop = rowTop - topInset;
  const spareHeight = viewportHeight - topInset - rowHeight;
  if (alignment === "top" || spareHeight <= 0) {
    return Math.max(0, alignedToTop);
  }
  if (alignment === "center") {
    return Math.max(0, alignedToTop - spareHeight / 2);
  }
  const alignedToBottom = rowTop + rowHeight - viewportHeight;
  return Math.max(0, Math.min(alignedToTop, Math.max(alignedToBottom, scrollTop)));
}
