import type { EntryRow, OpenBranch, RowWithAncestors } from "./tree-rows.ts";

const MAX_STICKY_HEADERS = 7;
const MAX_STICKY_VIEWPORT_SHARE = 0.4;

export interface StickyHeader {
  readonly row: EntryRow;
  readonly rowIndex: number;
  readonly top: number;
}

export interface StickyHeaderOptions {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly rowHeight: number;
  readonly getRowWithAncestors: (rowIndex: number) => RowWithAncestors | undefined;
}

export function maxStickyHeaders(viewportHeight: number, rowHeight: number): number {
  const fitting = Math.floor((viewportHeight * MAX_STICKY_VIEWPORT_SHARE) / rowHeight);
  return Math.min(MAX_STICKY_HEADERS, fitting);
}

function openBranchesAt(
  located: RowWithAncestors,
  isPartlyScrolledPast: boolean,
): readonly OpenBranch[] {
  const { row, rowIndex, endRowIndex, ancestors } = located;
  if (isPartlyScrolledPast && row.kind === "entry" && row.expanded) {
    return [...ancestors, { row, rowIndex, endRowIndex }];
  }
  return ancestors;
}

export function findStickyHeaders(options: StickyHeaderOptions): readonly StickyHeader[] {
  const { scrollTop, viewportHeight, rowHeight, getRowWithAncestors } = options;
  const headers: StickyHeader[] = [];
  const maxHeaders = maxStickyHeaders(viewportHeight, rowHeight);
  while (headers.length < maxHeaders) {
    const slot = headers.length;
    const slotTop = scrollTop + slot * rowHeight;
    const coveredIndex = Math.floor(slotTop / rowHeight);
    const located = getRowWithAncestors(coveredIndex);
    if (!located) {
      break;
    }
    const branches = openBranchesAt(located, slotTop > coveredIndex * rowHeight);
    const branch = branches[slot];
    const headerAbove = headers.at(-1);
    if (!branch || (headerAbove && branches[slot - 1]!.rowIndex !== headerAbove.rowIndex)) {
      break;
    }
    const pushedOutTop = branch.endRowIndex * rowHeight - scrollTop - rowHeight;
    const naturalTop = slot * rowHeight;
    const top = Math.min(naturalTop, pushedOutTop);
    headers.push({
      row: branch.row,
      rowIndex: branch.rowIndex,
      top,
    });
    if (top < naturalTop) {
      break;
    }
  }
  return headers;
}
