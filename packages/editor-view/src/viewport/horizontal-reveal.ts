export const HORIZONTAL_REVEAL_MARGIN_PX = 48;

const MAX_MARGIN_VIEWPORT_FRACTION = 0.25;

export function computeRevealScrollLeft(options: {
  readonly caretX: number;
  readonly lineTextStartX: number;
  readonly scrollLeft: number;
  readonly viewportWidth: number;
}): number {
  const { caretX, lineTextStartX, scrollLeft, viewportWidth } = options;
  const margin = Math.min(
    HORIZONTAL_REVEAL_MARGIN_PX,
    viewportWidth * MAX_MARGIN_VIEWPORT_FRACTION,
  );
  if (caretX - margin < scrollLeft) {
    const caretIsNearLineStart = caretX - lineTextStartX <= margin;
    return caretIsNearLineStart ? 0 : Math.max(0, caretX - margin);
  }
  if (caretX + margin > scrollLeft + viewportWidth) {
    return caretX + margin - viewportWidth;
  }
  return scrollLeft;
}
