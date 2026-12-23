import type { DirectoryEntry } from "@irudd-text/authority";
import type { DirectoryNode, LeadingNotice, TrailingNotice } from "./directory-node.ts";

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

export interface EntryRow {
  readonly kind: "entry";
  readonly key: string;
  readonly path: string;
  readonly entry: DirectoryEntry;
  readonly names: readonly string[];
  readonly segmentPaths: readonly string[];
  readonly depth: number;
  readonly expanded: boolean;
  readonly loading: boolean;
  readonly positionInSet: number;
  readonly setSize: number;
}

export interface NoticeRow {
  readonly kind: "notice";
  readonly key: string;
  readonly directoryPath: string;
  readonly notice: LeadingNotice | TrailingNotice;
  readonly text: string;
  readonly depth: number;
}

export type FileTreeRow = EntryRow | NoticeRow;

export interface OpenBranch {
  readonly row: EntryRow;
  readonly rowIndex: number;
  readonly endRowIndex: number;
}

export interface RowWithAncestors {
  readonly row: FileTreeRow;
  readonly rowIndex: number;
  readonly endRowIndex: number;
  readonly ancestors: readonly OpenBranch[];
}

interface JoinedDirectories {
  readonly entry: DirectoryEntry;
  readonly names: readonly string[];
  readonly last: DirectoryNode | undefined;
}

interface RowRange {
  readonly start: number;
  readonly end: number;
}

function followOnlySubdirectories(parent: DirectoryNode, entryIndex: number): JoinedDirectories {
  let entry = parent.entries![entryIndex]!;
  const names = [entry.name];
  let last = parent.children.get(entry.name);
  for (let only = last?.onlySubdirectory; last && only; only = last?.onlySubdirectory) {
    entry = only;
    names.push(only.name);
    last = last.children.get(only.name);
  }
  return { entry, names, last };
}

function toEntryRow(
  parent: DirectoryNode,
  entryIndex: number,
  depth: number,
  joined: JoinedDirectories,
): EntryRow {
  const first = parent.entries![entryIndex]!;
  const key = parent.pathOf(first.name);
  const expanded = joined.last?.expanded === true;
  const segmentPaths = joined.names.map((_, index) =>
    parent.pathOf(...joined.names.slice(0, index + 1)),
  );
  return {
    kind: "entry",
    key,
    path: joined.last?.treePath ?? parent.pathOf(...joined.names),
    entry: joined.entry,
    names: joined.names,
    segmentPaths,
    depth,
    expanded,
    loading: expanded && joined.last?.leadingNotice === "loading",
    positionInSet: entryIndex + 1,
    setSize: parent.totalEntries,
  };
}

function describeNotice(node: DirectoryNode, notice: NoticeRow["notice"]): string {
  if (notice === "loading") {
    return "Loading...";
  }
  if (notice === "empty") {
    return "(empty folder)";
  }
  if (notice === "error") {
    return `${node.error} (click to try again)`;
  }
  if (notice === "more-failed") {
    return `${node.moreError} (click to try again)`;
  }
  const shown = NUMBER_FORMAT.format(node.entries?.length ?? 0);
  return `Loading more... (${shown} of ${NUMBER_FORMAT.format(node.totalEntries)})`;
}

function toNoticeRow(node: DirectoryNode, notice: NoticeRow["notice"], depth: number): NoticeRow {
  return {
    kind: "notice",
    key: `${notice}:${node.treePath}`,
    directoryPath: node.treePath,
    notice,
    text: describeNotice(node, notice),
    depth,
  };
}

function collectEntryRows(
  node: DirectoryNode,
  depth: number,
  firstEntryRow: number,
  range: RowRange,
  output: FileTreeRow[],
): void {
  const counts = node.rowCounts;
  const skippedRows = Math.max(0, range.start - firstEntryRow);
  if (skippedRows >= counts.total) {
    return;
  }
  const position = counts.entryAtRow(skippedRows);
  let rowIndex = firstEntryRow + position.firstRow;
  const entryCount = node.entries!.length;
  for (let index = position.entryIndex; index < entryCount && rowIndex < range.end; index++) {
    const joined = followOnlySubdirectories(node, index);
    if (rowIndex >= range.start) {
      output.push(toEntryRow(node, index, depth, joined));
    }
    const rowCount = counts.get(index);
    if (rowCount > 1) {
      collectRows(joined.last!, depth + 1, rowIndex + 1, range, output);
    }
    rowIndex += rowCount;
  }
}

function collectRows(
  node: DirectoryNode,
  depth: number,
  firstRow: number,
  range: RowRange,
  output: FileTreeRow[],
): void {
  const isInRange = (rowIndex: number): boolean => rowIndex >= range.start && rowIndex < range.end;
  const { leadingNotice, trailingNotice } = node;
  if (leadingNotice !== undefined && isInRange(firstRow)) {
    output.push(toNoticeRow(node, leadingNotice, depth));
  }
  const firstEntryRow = firstRow + node.firstEntryRow;
  collectEntryRows(node, depth, firstEntryRow, range, output);
  if (trailingNotice !== undefined && isInRange(firstEntryRow + node.rowCounts.total)) {
    output.push(toNoticeRow(node, trailingNotice, depth));
  }
}

export function rowsInRange(
  root: DirectoryNode,
  start: number,
  end: number,
): readonly FileTreeRow[] {
  const rows: FileTreeRow[] = [];
  collectRows(root, 0, 0, { start, end: Math.min(end, root.contentRowCount) }, rows);
  return rows;
}

function noticeAt(node: DirectoryNode, rowInNode: number): NoticeRow["notice"] | undefined {
  if (rowInNode < node.firstEntryRow) {
    return node.leadingNotice;
  }
  return rowInNode >= node.firstEntryRow + node.rowCounts.total ? node.trailingNotice : undefined;
}

export function rowWithAncestors(
  root: DirectoryNode,
  rowIndex: number,
): RowWithAncestors | undefined {
  if (rowIndex < 0 || rowIndex >= root.contentRowCount) {
    return undefined;
  }
  const ancestors: OpenBranch[] = [];
  let node = root;
  let firstRow = 0;
  for (;;) {
    const notice = noticeAt(node, rowIndex - firstRow);
    if (notice !== undefined) {
      const row = toNoticeRow(node, notice, ancestors.length);
      return { row, rowIndex, endRowIndex: rowIndex + 1, ancestors };
    }
    const firstEntryRow = firstRow + node.firstEntryRow;
    const position = node.rowCounts.entryAtRow(rowIndex - firstEntryRow);
    const joined = followOnlySubdirectories(node, position.entryIndex);
    const entryRow = firstEntryRow + position.firstRow;
    const branch: OpenBranch = {
      row: toEntryRow(node, position.entryIndex, ancestors.length, joined),
      rowIndex: entryRow,
      endRowIndex: entryRow + node.rowCounts.get(position.entryIndex),
    };
    if (entryRow === rowIndex) {
      return { ...branch, ancestors };
    }
    ancestors.push(branch);
    node = joined.last!;
    firstRow = entryRow + 1;
  }
}

function firstContentRow(node: DirectoryNode): number | undefined {
  if (!node.parent) {
    return 0;
  }
  const ownRow = node.expanded ? rowOfDirectory(node) : undefined;
  return ownRow === undefined ? undefined : ownRow + 1;
}

export function rowOfDirectory(node: DirectoryNode): number | undefined {
  return node.parent ? rowOfEntry(node.parent, node.entryIndex) : undefined;
}

export function rowOfEntry(parent: DirectoryNode, entryIndex: number): number | undefined {
  if (parent.parent && parent.onlySubdirectory) {
    return rowOfDirectory(parent);
  }
  const firstRow = firstContentRow(parent);
  return firstRow === undefined
    ? undefined
    : firstRow + parent.firstEntryRow + parent.rowCounts.rowsBefore(entryIndex);
}

export function rowOfNotice(node: DirectoryNode, notice: NoticeRow["notice"]): number | undefined {
  const firstRow = firstContentRow(node);
  if (firstRow === undefined) {
    return undefined;
  }
  if (node.leadingNotice === notice) {
    return firstRow;
  }
  return node.trailingNotice === notice
    ? firstRow + node.firstEntryRow + node.rowCounts.total
    : undefined;
}
