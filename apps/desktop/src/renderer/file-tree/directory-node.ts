import type { DirectoryEntry } from "@irudd-text/authority";
import { RowCounts } from "./row-counts.ts";

export type LeadingNotice = "loading" | "error" | "empty";
export type TrailingNotice = "more" | "more-failed";

export interface DirectoryContents {
  readonly canonicalPath: string;
  readonly entries: readonly DirectoryEntry[];
  readonly totalEntries: number;
  readonly nextCursor: string | undefined;
}

function pathSeparatorOf(absolutePath: string): string {
  return absolutePath.startsWith("/") ? "/" : "\\";
}

function joinTreePath(parentPath: string, name: string): string {
  const separator = pathSeparatorOf(parentPath);
  return parentPath.endsWith(separator)
    ? `${parentPath}${name}`
    : `${parentPath}${separator}${name}`;
}

function isSameEntry(left: DirectoryEntry, right: DirectoryEntry): boolean {
  return (
    left.name === right.name &&
    left.kind === right.kind &&
    left.isSymlink === right.isSymlink &&
    left.path === right.path
  );
}

function countRowsBelow(directory: DirectoryNode): number {
  let last = directory;
  while (last.expanded) {
    const only = last.onlySubdirectory;
    if (!only) {
      return last.contentRowCount;
    }
    const child = last.children.get(only.name);
    if (!child) {
      return 0;
    }
    last = child;
  }
  return 0;
}

function publishRowCountUpwards(directory: DirectoryNode): void {
  let node = directory;
  while (node.parent?.children.get(node.name) === node) {
    const { rowCounts } = node.parent;
    const ownRows = 1 + countRowsBelow(node);
    if (rowCounts.get(node.entryIndex) === ownRows) {
      return;
    }
    rowCounts.set(node.entryIndex, ownRows);
    node = node.parent;
  }
}

export class DirectoryNode {
  readonly parent: DirectoryNode | undefined;
  readonly name: string;
  readonly treePath: string;
  readonly children = new Map<string, DirectoryNode>();

  expanded = false;
  error: string | undefined;
  moreError: string | undefined;

  private indexInParent = 0;
  private contents: DirectoryContents | undefined;
  private counts = new RowCounts(0);
  private indexByName = new Map<string, number>();

  constructor(name: string, parent?: DirectoryNode) {
    this.name = name;
    this.parent = parent;
    this.treePath = parent ? joinTreePath(parent.treePath, name) : name;
    this.indexInParent = parent?.indexOf(name) ?? 0;
  }

  get entries(): readonly DirectoryEntry[] | undefined {
    return this.contents?.entries;
  }

  get totalEntries(): number {
    return this.contents?.totalEntries ?? 0;
  }

  get nextCursor(): string | undefined {
    return this.contents?.nextCursor;
  }

  get canonicalPath(): string {
    return this.contents?.canonicalPath ?? this.treePath;
  }

  get entryIndex(): number {
    return this.indexInParent;
  }

  get rowCounts(): RowCounts {
    return this.counts;
  }

  get leadingNotice(): LeadingNotice | undefined {
    if (this.error !== undefined) {
      return "error";
    }
    if (this.contents === undefined) {
      return "loading";
    }
    return this.contents.entries.length === 0 ? "empty" : undefined;
  }

  get trailingNotice(): TrailingNotice | undefined {
    if (this.nextCursor === undefined) {
      return undefined;
    }
    return this.moreError === undefined ? "more" : "more-failed";
  }

  get firstEntryRow(): number {
    return this.leadingNotice === undefined ? 0 : 1;
  }

  get contentRowCount(): number {
    return this.firstEntryRow + this.counts.total + (this.trailingNotice === undefined ? 0 : 1);
  }

  get onlySubdirectory(): DirectoryEntry | undefined {
    const [only, second] = this.contents?.entries ?? [];
    const isWholeListing = this.error === undefined && this.nextCursor === undefined;
    if (!only || second || !isWholeListing || only.kind !== "directory" || only.isSymlink) {
      return undefined;
    }
    return only;
  }

  get isJoinedToParentRow(): boolean {
    return this.parent?.parent !== undefined && this.parent.onlySubdirectory?.name === this.name;
  }

  pathOf(...names: readonly string[]): string {
    return names.reduce(joinTreePath, this.treePath);
  }

  indexOf(entryName: string): number | undefined {
    return this.indexByName.get(entryName);
  }

  entryNamed(entryName: string): DirectoryEntry | undefined {
    const index = this.indexOf(entryName);
    return index === undefined ? undefined : this.entries?.[index];
  }

  childAt(entryName: string): DirectoryNode {
    let child = this.children.get(entryName);
    if (!child) {
      child = new DirectoryNode(entryName, this);
      this.children.set(entryName, child);
    }
    return child;
  }

  hasSameContents(next: DirectoryContents): boolean {
    const current = this.contents;
    return (
      current !== undefined &&
      current.canonicalPath === next.canonicalPath &&
      current.totalEntries === next.totalEntries &&
      (current.nextCursor === undefined) === (next.nextCursor === undefined) &&
      current.entries.length === next.entries.length &&
      current.entries.every((entry, index) => isSameEntry(entry, next.entries[index]!))
    );
  }

  replaceContents(next: DirectoryContents): readonly DirectoryNode[] {
    this.contents = next;
    this.indexByName = new Map(next.entries.map((entry, index) => [entry.name, index]));
    const removed: DirectoryNode[] = [];
    for (const child of this.children.values()) {
      if (this.stillLists(child)) {
        child.indexInParent = this.indexOf(child.name)!;
      } else {
        this.children.delete(child.name);
        removed.push(child);
      }
    }
    this.recount();
    return removed;
  }

  appendPage(page: DirectoryContents): void {
    const known = this.entries ?? [];
    const added = page.entries.filter((entry) => !this.indexByName.has(entry.name));
    for (const entry of added) {
      this.indexByName.set(entry.name, this.indexByName.size);
    }
    this.contents = { ...page, entries: [...known, ...added] };
    this.recount();
  }

  publishRowCount(): void {
    publishRowCountUpwards(this);
  }

  clearContents(): void {
    this.contents = undefined;
    this.counts = new RowCounts(0);
    this.indexByName.clear();
    this.children.clear();
  }

  private stillLists(child: DirectoryNode): boolean {
    return this.entryNamed(child.name)?.kind === "directory";
  }

  private recount(): void {
    this.counts = new RowCounts(this.entries?.length ?? 0);
    for (const child of this.children.values()) {
      this.counts.set(child.indexInParent, 1 + countRowsBelow(child));
    }
  }
}
