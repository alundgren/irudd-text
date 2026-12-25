import { createRowLabel } from "./row-label.ts";
import type { EntryRow, FileTreeRow, NoticeRow } from "./tree-rows.ts";

export const TREE_ROW_HEIGHT_PX = 27;

const INDENT_STEP_PX = 14;
const BASE_PADDING_PX = 8;

export interface RowAppearance {
  readonly active: boolean;
  readonly open: boolean;
  readonly focused: boolean;
  readonly tabStop: boolean;
  readonly parked: boolean;
}

function createGlyph(): HTMLSpanElement {
  const glyph = document.createElement("span");
  glyph.className = "tree-glyph";
  glyph.setAttribute("aria-hidden", "true");
  return glyph;
}

function createSymlinkBadge(): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = "tree-symlink";
  badge.textContent = "↗";
  badge.title = "Symbolic link";
  return badge;
}

function createEntryContents(row: EntryRow): readonly HTMLElement[] {
  const contents = [createGlyph(), createRowLabel(row)];
  return row.entry.isSymlink ? [...contents, createSymlinkBadge()] : contents;
}

function hasSameContents(left: FileTreeRow | undefined, right: FileTreeRow): boolean {
  if (left?.kind === "notice" && right.kind === "notice") {
    return left.text === right.text;
  }
  return (
    left?.kind === "entry" &&
    right.kind === "entry" &&
    left.path === right.path &&
    left.expanded === right.expanded &&
    left.loading === right.loading &&
    left.entry.kind === right.entry.kind &&
    left.entry.isSymlink === right.entry.isSymlink
  );
}

function setOptionalAttribute(
  element: HTMLElement,
  name: string,
  value: string | number | undefined,
): void {
  if (value === undefined) {
    element.removeAttribute(name);
  } else if (element.getAttribute(name) !== String(value)) {
    element.setAttribute(name, String(value));
  }
}

function describesFailure(row: NoticeRow): boolean {
  return row.notice === "error" || row.notice === "more-failed";
}

export class RowElement {
  readonly element: HTMLDivElement;
  private shownRow: FileTreeRow | undefined;

  constructor() {
    this.element = document.createElement("div");
    this.element.className = "tree-row";
  }

  get row(): FileTreeRow {
    return this.shownRow!;
  }

  show(row: FileTreeRow, appearance: RowAppearance): void {
    const { element } = this;
    if (!hasSameContents(this.shownRow, row)) {
      if (row.kind === "entry") {
        element.replaceChildren(...createEntryContents(row));
      } else {
        element.textContent = row.text;
        element.title = row.text;
      }
    }
    this.shownRow = row;
    element.style.paddingLeft = `${BASE_PADDING_PX + row.depth * INDENT_STEP_PX}px`;
    element.tabIndex = appearance.tabStop ? 0 : -1;
    element.classList.toggle("is-active", appearance.active);
    element.classList.toggle("is-open", appearance.open);
    element.classList.toggle("is-focused", appearance.focused);
    element.classList.toggle("is-parked", appearance.parked);
    element.classList.toggle("tree-row-muted", row.kind === "notice" && !describesFailure(row));
    element.classList.toggle("tree-row-error", row.kind === "notice" && describesFailure(row));
    this.describeToAssistiveTechnology(row, appearance);
  }

  setFileState(active: boolean, open: boolean): void {
    const { element } = this;
    element.classList.toggle("is-active", active);
    element.classList.toggle("is-open", open);
    if (this.shownRow?.kind === "entry") {
      setOptionalAttribute(element, "aria-selected", String(active));
    }
  }

  private describeToAssistiveTechnology(row: FileTreeRow, appearance: RowAppearance): void {
    const { element } = this;
    const entryRow = row.kind === "entry" ? row : undefined;
    const isDirectory = entryRow?.entry.kind === "directory";
    setOptionalAttribute(element, "role", "treeitem");
    setOptionalAttribute(element, "aria-label", entryRow?.names.join("/"));
    setOptionalAttribute(element, "aria-level", row.depth + 1);
    setOptionalAttribute(element, "aria-posinset", entryRow?.positionInSet);
    setOptionalAttribute(element, "aria-setsize", entryRow?.setSize);
    setOptionalAttribute(
      element,
      "aria-expanded",
      isDirectory ? String(entryRow.expanded) : undefined,
    );
    setOptionalAttribute(element, "aria-selected", entryRow && String(appearance.active));
    setOptionalAttribute(element, "data-path", entryRow?.path);
    setOptionalAttribute(element, "data-kind", entryRow?.entry.kind);
  }
}
