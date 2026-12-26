import { ICONS, type IconName } from "../shared/icons.ts";
import { createRowLabel } from "./row-label.ts";
import type { EntryRow, FileTreeRow, NoticeRow } from "./tree-rows.ts";

export const TREE_ROW_HEIGHT_PX = 27;

const INDENT_STEP_PX = 14;
const BASE_PADDING_PX = 4;

export interface RowAppearance {
  readonly active: boolean;
  readonly open: boolean;
  readonly focused: boolean;
  readonly tabStop: boolean;
  readonly parked: boolean;
}

const SVG = "http://www.w3.org/2000/svg";

function drawIcon(name: IconName): SVGSVGElement {
  const { frame, path } = ICONS[name];
  const icon = document.createElementNS(SVG, "svg");
  icon.setAttribute("class", "icon");
  icon.setAttribute("viewBox", frame);
  icon.setAttribute("aria-hidden", "true");
  icon.appendChild(document.createElementNS(SVG, "path")).setAttribute("d", path);
  return icon;
}

const drawnIcons = new Map<IconName, SVGSVGElement>();

function createIcon(name: IconName): Node {
  const drawn = drawnIcons.get(name) ?? drawIcon(name);
  drawnIcons.set(name, drawn);
  return drawn.cloneNode(true);
}

function createGlyph(isFolder: boolean): HTMLSpanElement {
  const glyph = document.createElement("span");
  glyph.className = "tree-glyph";
  if (isFolder) {
    glyph.append(createIcon("next"));
  }
  return glyph;
}

function createSymlinkBadge(): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = "tree-symlink";
  badge.append(createIcon("link"));
  badge.title = "Symbolic link";
  return badge;
}

function createEntryContents(row: EntryRow): readonly Node[] {
  const isFolder = row.entry.kind === "directory";
  const icon = createIcon(isFolder ? "folder" : "file");
  const contents = [createGlyph(isFolder), icon, createRowLabel(row)];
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

function hasSameEntryMetadata(left: EntryRow, right: EntryRow): boolean {
  return (
    left.path === right.path &&
    left.expanded === right.expanded &&
    left.loading === right.loading &&
    left.positionInSet === right.positionInSet &&
    left.setSize === right.setSize &&
    left.entry.kind === right.entry.kind &&
    left.entry.isSymlink === right.entry.isSymlink &&
    left.names.length === right.names.length &&
    left.names.every((name, index) => name === right.names[index])
  );
}

function hasSameRowMetadata(left: FileTreeRow | undefined, right: FileTreeRow): boolean {
  if (!left || left.kind !== right.kind || left.depth !== right.depth) {
    return false;
  }
  return left.kind === "notice" && right.kind === "notice"
    ? left.notice === right.notice && left.text === right.text
    : left.kind === "entry" && right.kind === "entry" && hasSameEntryMetadata(left, right);
}

function hasSameAppearance(left: RowAppearance | undefined, right: RowAppearance): boolean {
  return (
    left !== undefined &&
    left.active === right.active &&
    left.open === right.open &&
    left.focused === right.focused &&
    left.tabStop === right.tabStop &&
    left.parked === right.parked
  );
}

function applyAppearanceChanges(
  element: HTMLElement,
  previous: RowAppearance | undefined,
  next: RowAppearance,
): void {
  if (previous?.tabStop !== next.tabStop) {
    element.tabIndex = next.tabStop ? 0 : -1;
  }
  if (previous?.active !== next.active) {
    element.classList.toggle("is-active", next.active);
  }
  if (previous?.open !== next.open) {
    element.classList.toggle("is-open", next.open);
  }
  if (previous?.focused !== next.focused) {
    element.classList.toggle("is-focused", next.focused);
  }
  if (previous?.parked !== next.parked) {
    element.classList.toggle("is-parked", next.parked);
  }
}

export class RowElement {
  readonly element: HTMLDivElement;
  private shownRow: FileTreeRow | undefined;
  private shownAppearance: RowAppearance | undefined;
  private hasAriaRole = false;

  constructor() {
    this.element = document.createElement("div");
    this.element.className = "tree-row";
  }

  get row(): FileTreeRow {
    return this.shownRow!;
  }

  show(row: FileTreeRow, appearance: RowAppearance): void {
    const previousRow = this.shownRow;
    const previousAppearance = this.shownAppearance;
    const sameMetadata = hasSameRowMetadata(previousRow, row);
    if (sameMetadata && hasSameAppearance(previousAppearance, appearance)) {
      this.shownRow = row;
      return;
    }

    const { element } = this;
    if (!hasSameContents(previousRow, row)) {
      this.updateContents(row);
    }
    this.shownRow = row;
    this.shownAppearance = appearance;

    if (previousRow?.depth !== row.depth) {
      element.style.paddingLeft = `${BASE_PADDING_PX + row.depth * INDENT_STEP_PX}px`;
    }
    applyAppearanceChanges(element, previousAppearance, appearance);
    if (!sameMetadata) {
      element.classList.toggle("tree-row-muted", row.kind === "notice" && !describesFailure(row));
      element.classList.toggle("tree-row-error", row.kind === "notice" && describesFailure(row));
      this.describeToAssistiveTechnology(row, appearance);
    } else if (previousAppearance?.active !== appearance.active && row.kind === "entry") {
      setOptionalAttribute(element, "aria-selected", String(appearance.active));
    }
  }

  private updateContents(row: FileTreeRow): void {
    const { element } = this;
    if (row.kind === "entry") {
      element.replaceChildren(...createEntryContents(row));
      element.removeAttribute("title");
    } else {
      element.textContent = row.text;
      element.title = row.text;
    }
  }

  setFileState(active: boolean, open: boolean): void {
    const previous = this.shownAppearance;
    if (previous && previous.active === active && previous.open === open) {
      return;
    }
    if (previous) {
      this.shownAppearance = { ...previous, active, open };
    }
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
    if (!this.hasAriaRole) {
      element.setAttribute("role", "treeitem");
      this.hasAriaRole = true;
    }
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
