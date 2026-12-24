const SPACE_BEFORE_DIGITS = 1;
const FEWEST_DIGITS = 3;
const SPACE_AFTER_DIGITS = 1;

export function gutterColumnsFor(lineCount: number): number {
  const digits = Math.max(FEWEST_DIGITS, String(lineCount).length);
  return SPACE_BEFORE_DIGITS + digits + SPACE_AFTER_DIGITS;
}

export function styleGutter(gutter: HTMLElement): void {
  gutter.style.display = "inline-block";
  gutter.style.boxSizing = "border-box";
  gutter.style.flex = "none";
  gutter.style.width = "var(--irudd-gutter-width)";
  gutter.style.paddingRight = `${SPACE_AFTER_DIGITS}ch`;
  gutter.style.textAlign = "right";
  gutter.style.userSelect = "none";
}

export function setGutterColumns(rows: HTMLElement, columns: number): void {
  rows.style.setProperty("--irudd-gutter-width", `${columns}ch`);
}
