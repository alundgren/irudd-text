import type { DirectoryEntry, ReadDirectoryResult } from "@irudd-text/authority";
import { DirectoryNode, type DirectoryContents } from "./directory-node.ts";
import { DirectoryWatches, type DirectoryWatchBridge } from "./directory-watches.ts";
import { runLimited } from "./run-limited.ts";
import {
  rowOfDirectory,
  rowOfEntry,
  rowOfNotice,
  rowWithAncestors,
  rowsInRange,
  type FileTreeRow,
  type RowWithAncestors,
} from "./tree-rows.ts";

const MAX_DIRECTORIES_OPENED_AT_ONCE = 32;
const MAX_PARALLEL_LOADS = 8;
const MAX_SAVED_EXPANDED_PATHS = 2_000;
const SAVED_PATH_SEPARATOR = "/";

export interface DirectoryReaderBridge extends DirectoryWatchBridge {
  readonly readDirectory: (
    params: { readonly path: string; readonly cursor?: string | undefined },
    signal?: AbortSignal,
  ) => Promise<ReadDirectoryResult>;
}

export interface SetRootOptions {
  readonly expandedPaths?: Promise<readonly string[]> | undefined;
}

interface RunningLoad {
  readonly controller: AbortController;
  changedMeanwhile: boolean;
  nextPageRequested: boolean;
  done: Promise<void>;
}

export interface ClosestAncestor {
  readonly rowIndex: number;
  readonly expanded: boolean;
}

function comparablePath(targetPath: string): string {
  return targetPath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function formatReadError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toContents(result: ReadDirectoryResult): DirectoryContents {
  return {
    canonicalPath: result.path,
    entries: result.entries,
    totalEntries: result.totalEntries,
    nextCursor: result.nextCursor,
  };
}

function isStillListingDirectories(entries: readonly DirectoryEntry[] | undefined): boolean {
  return entries?.at(-1)?.kind === "directory";
}

export class FileTreeModel {
  private readonly bridge: DirectoryReaderBridge;
  private readonly onChange: () => void;
  private readonly onExpansionChange: () => void;
  private readonly watches: DirectoryWatches;
  private readonly loads = new Map<DirectoryNode, RunningLoad>();
  private root: DirectoryNode | undefined;

  constructor(
    bridge: DirectoryReaderBridge,
    onChange: () => void,
    onExpansionChange: () => void = () => undefined,
  ) {
    this.bridge = bridge;
    this.onChange = onChange;
    this.onExpansionChange = onExpansionChange;
    this.watches = new DirectoryWatches(bridge);
  }

  getRootPath(): string | undefined {
    return this.root?.treePath;
  }

  getRowCount(): number {
    return this.root?.contentRowCount ?? 0;
  }

  getRows(start = 0, end = Number.POSITIVE_INFINITY): readonly FileTreeRow[] {
    return this.root ? rowsInRange(this.root, start, end) : [];
  }

  getRowWithAncestors(rowIndex: number): RowWithAncestors | undefined {
    return this.root && rowWithAncestors(this.root, rowIndex);
  }

  indexOfPath(treePath: string): number | undefined {
    const parent = this.findParent(treePath);
    const entryIndex = parent?.node.indexOf(parent.name);
    return parent && entryIndex !== undefined ? rowOfEntry(parent.node, entryIndex) : undefined;
  }

  indexOfRow(row: FileTreeRow): number | undefined {
    if (row.kind === "entry") {
      return this.indexOfPath(row.key);
    }
    const directory = this.findDirectory(row.directoryPath);
    return directory && rowOfNotice(directory, row.notice);
  }

  closestAncestorOf(row: FileTreeRow): ClosestAncestor | undefined {
    const names = this.namesBelowRoot(row.kind === "entry" ? row.key : row.directoryPath) ?? [];
    const directoryNames = row.kind === "entry" ? names.slice(0, -1) : names;
    for (let length = directoryNames.length; length > 0; length--) {
      const node = this.descend(directoryNames.slice(0, length));
      const rowIndex = node && rowOfDirectory(node);
      if (node && rowIndex !== undefined) {
        return { rowIndex, expanded: node.expanded };
      }
    }
    return undefined;
  }

  getExpandedPaths(): readonly string[] {
    const { root } = this;
    if (!root) {
      return [];
    }
    return this.listExpanded()
      .slice(1, MAX_SAVED_EXPANDED_PATHS + 1)
      .map((node) => this.namesBelowRoot(node.treePath)!.join(SAVED_PATH_SEPARATOR));
  }

  async setRoot(folderPath: string | undefined, options?: SetRootOptions): Promise<void> {
    if (folderPath === this.root?.treePath) {
      return;
    }
    const savedPaths = options?.expandedPaths?.catch(() => []);
    this.closeRoot();
    if (folderPath === undefined) {
      this.onChange();
      return;
    }
    const root = new DirectoryNode(folderPath);
    this.root = root;
    this.markExpanded(root);
    this.onChange();
    await this.load(root);
    const expandedPaths = await savedPaths;
    if (this.root === root && expandedPaths) {
      await this.restoreExpandedPaths(root, expandedPaths);
    }
  }

  async toggleDirectory(dirPath: string): Promise<void> {
    const node = this.findOrAddDirectory(dirPath);
    if (!node) {
      return;
    }
    if (this.lastJoinedDirectory(node).expanded) {
      this.collapseDirectory(dirPath);
      return;
    }
    await this.expand(node);
  }

  collapseDirectory(dirPath: string): void {
    const node = this.findDirectory(dirPath);
    if (!node?.parent) {
      return;
    }
    this.collapse(this.firstJoinedDirectory(node));
    this.onExpansionChange();
    this.onChange();
  }

  collapseDirectorySegment(dirPath: string): void {
    const node = this.findDirectory(dirPath);
    if (!node?.parent) {
      return;
    }
    this.collapse(node);
    node.clearContents();
    node.publishRowCount();
    this.onExpansionChange();
    this.onChange();
  }

  async refreshExpanded(): Promise<void> {
    await runLimited(this.listExpanded(), MAX_PARALLEL_LOADS, async (node) => {
      if (node.expanded) {
        await this.load(node);
      }
    });
  }

  async loadMore(dirPath: string): Promise<void> {
    const node = this.findDirectory(dirPath);
    if (!node?.expanded || node.nextCursor === undefined) {
      return;
    }
    const running = this.loads.get(node);
    if (running) {
      running.nextPageRequested = true;
      return;
    }
    await this.loadNextPage(node);
  }

  async retry(dirPath: string): Promise<void> {
    const node = this.findDirectory(dirPath);
    if (!node?.expanded) {
      return;
    }
    if (node.error === undefined) {
      await this.loadMore(dirPath);
    } else {
      await this.load(node);
    }
  }

  async openFoldersAbove(names: readonly string[]): Promise<number | undefined> {
    const { root } = this;
    let parent = root;
    let changed = false;
    await this.waitForContents(parent);
    for (let depth = 1; depth < names.length; depth++) {
      parent = await this.findRestorable(names.slice(0, depth));
      if (!parent || this.root !== root) {
        return undefined;
      }
      if (!parent.expanded) {
        this.markExpanded(parent);
        this.onExpansionChange();
        this.onChange();
        changed = true;
      }
      await this.waitForContents(parent);
    }
    const name = names.at(-1);
    if (!parent || name === undefined || !(await this.findListed(parent, name))) {
      return undefined;
    }
    if (changed) {
      this.onChange();
    }
    return this.root === root ? rowOfEntry(parent, parent.indexOf(name) ?? 0) : undefined;
  }

  async openFolderAt(names: readonly string[]): Promise<number | undefined> {
    const rowIndex = await this.openFoldersAbove(names);
    const parent = this.descend(names.slice(0, -1));
    const name = names.at(-1);
    if (rowIndex === undefined || !parent || name === undefined) {
      return undefined;
    }
    const entryIndex = parent.indexOf(name);
    if (entryIndex === undefined || parent.entryNamed(name)?.kind !== "directory") {
      return undefined;
    }
    const folder = parent.childAt(name);
    if (!this.lastJoinedDirectory(folder).expanded) {
      await this.expand(folder);
    }
    return rowOfEntry(parent, entryIndex);
  }

  closeFolderAt(names: readonly string[]): void {
    const folder = this.descend(names);
    if (folder) {
      this.collapseDirectory(folder.treePath);
    }
  }

  async followRename(names: readonly string[], newName: string): Promise<void> {
    const { root } = this;
    const parent = this.descend(names.slice(0, -1));
    if (!root || !parent?.expanded) {
      return;
    }
    const last = names.length - 1;
    const expandedPaths = this.getExpandedPaths().map((savedPath) => {
      const own = savedPath.split(SAVED_PATH_SEPARATOR);
      const isRenamed = names.every((name, index) => own[index] === name);
      return (isRenamed ? own.with(last, newName) : own).join(SAVED_PATH_SEPARATOR);
    });
    await this.load(parent);
    if (this.root === root) {
      await this.restoreExpandedPaths(root, expandedPaths);
      this.onExpansionChange();
    }
  }

  handleDirectoryChanged(changedPath: string): void {
    const changed = comparablePath(changedPath);
    for (const node of this.listExpanded()) {
      if (comparablePath(node.canonicalPath) === changed) {
        void this.load(node);
      }
    }
  }

  dispose(): void {
    this.closeRoot();
  }

  private closeRoot(): void {
    for (const load of this.loads.values()) {
      load.controller.abort();
    }
    this.loads.clear();
    this.watches.stopAll();
    this.root = undefined;
  }

  private namesBelowRoot(treePath: string): readonly string[] | undefined {
    const rootPath = this.root?.treePath;
    if (rootPath === undefined || !treePath.startsWith(rootPath)) {
      return undefined;
    }
    const separator = rootPath.startsWith("/") ? "/" : "\\";
    return treePath
      .slice(rootPath.length)
      .split(separator)
      .filter((name) => name.length > 0);
  }

  private descend(names: readonly string[]): DirectoryNode | undefined {
    let node = this.root;
    for (const name of names) {
      node = node?.children.get(name);
    }
    return node;
  }

  private findDirectory(treePath: string): DirectoryNode | undefined {
    const names = this.namesBelowRoot(treePath);
    return names && this.descend(names);
  }

  private findParent(
    treePath: string,
  ): { readonly node: DirectoryNode; readonly name: string } | undefined {
    const names = this.namesBelowRoot(treePath) ?? [];
    const name = names.at(-1);
    const node = this.descend(names.slice(0, -1));
    return node && name !== undefined ? { node, name } : undefined;
  }

  private findOrAddDirectory(treePath: string): DirectoryNode | undefined {
    const parent = this.findParent(treePath);
    return parent?.node.entryNamed(parent.name)?.kind === "directory"
      ? parent.node.childAt(parent.name)
      : undefined;
  }

  private firstJoinedDirectory(node: DirectoryNode): DirectoryNode {
    let first = node;
    while (first.parent && first.isJoinedToParentRow) {
      first = first.parent;
    }
    return first;
  }

  private lastJoinedDirectory(node: DirectoryNode): DirectoryNode {
    let last = node;
    for (let only = last.onlySubdirectory; only; only = last.onlySubdirectory) {
      last = last.childAt(only.name);
    }
    return last;
  }

  private listExpanded(): readonly DirectoryNode[] {
    const expanded = this.root?.expanded ? [this.root] : [];
    for (const node of expanded) {
      for (const child of node.children.values()) {
        if (child.expanded) {
          expanded.push(child);
        }
      }
    }
    return expanded;
  }

  private markExpanded(node: DirectoryNode): void {
    node.expanded = true;
    this.watches.start(node, this.root!.treePath);
    node.publishRowCount();
  }

  private collapse(node: DirectoryNode): void {
    if (!node.expanded) {
      return;
    }
    node.expanded = false;
    node.error = undefined;
    node.moreError = undefined;
    this.loads.get(node)?.controller.abort();
    this.loads.delete(node);
    this.watches.stop(node);
    node.publishRowCount();
    for (const child of node.children.values()) {
      this.collapse(child);
    }
  }

  private async expand(node: DirectoryNode): Promise<void> {
    const opened: DirectoryNode[] = [];
    let next: DirectoryNode | undefined = this.firstJoinedDirectory(node);
    while (next && opened.length < MAX_DIRECTORIES_OPENED_AT_ONCE) {
      if (!next.expanded) {
        this.markExpanded(next);
        opened.push(next);
      }
      const only: DirectoryEntry | undefined = next.onlySubdirectory;
      next = only && next.childAt(only.name);
    }
    this.onExpansionChange();
    this.onChange();
    await Promise.all(opened.map((directory) => this.load(directory)));
    const last = opened.at(-1);
    if (last) {
      await this.openOnlySubdirectories(last, MAX_DIRECTORIES_OPENED_AT_ONCE - opened.length);
    }
  }

  private async openOnlySubdirectories(
    openedDirectory: DirectoryNode,
    remaining: number,
  ): Promise<void> {
    const only = openedDirectory.expanded ? openedDirectory.onlySubdirectory : undefined;
    const child = only && openedDirectory.childAt(only.name);
    if (!child || child.expanded || remaining <= 0) {
      return;
    }
    this.markExpanded(child);
    this.onExpansionChange();
    this.onChange();
    await this.load(child);
    await this.openOnlySubdirectories(child, remaining - 1);
  }

  private async restoreExpandedPaths(
    root: DirectoryNode,
    expandedPaths: readonly string[],
  ): Promise<void> {
    const levels = Map.groupBy(
      expandedPaths.map((savedPath) => savedPath.split(SAVED_PATH_SEPARATOR)),
      (names) => names.length,
    );
    for (let depth = 1; levels.has(depth); depth++) {
      const opened: DirectoryNode[] = [];
      for (const names of levels.get(depth)!) {
        const directory = await this.findRestorable(names);
        if (this.root !== root) {
          return;
        }
        if (directory && !directory.expanded) {
          this.markExpanded(directory);
          opened.push(directory);
        }
      }
      this.onChange();
      await runLimited(opened, MAX_PARALLEL_LOADS, async (directory) => {
        if (directory.expanded) {
          await this.load(directory);
        }
      });
      if (this.root !== root) {
        return;
      }
    }
  }

  private async waitForContents(node: DirectoryNode | undefined): Promise<void> {
    if (node?.expanded && node.entries === undefined) {
      await (this.loads.get(node)?.done ?? this.load(node));
    }
  }

  private async findListed(parent: DirectoryNode, name: string): Promise<boolean> {
    if (await this.loadUntilListed(parent, name)) {
      return true;
    }
    await this.load(parent);
    return this.loadUntilListed(parent, name);
  }

  private async loadUntilListed(parent: DirectoryNode, name: string): Promise<boolean> {
    while (
      parent.expanded &&
      parent.indexOf(name) === undefined &&
      parent.nextCursor !== undefined &&
      parent.moreError === undefined
    ) {
      await (this.loads.get(parent)?.done ?? this.loadNextPage(parent));
    }
    return parent.expanded && parent.indexOf(name) !== undefined;
  }

  private async findRestorable(names: readonly string[]): Promise<DirectoryNode | undefined> {
    const parent = this.descend(names.slice(0, -1));
    const name = names.at(-1)!;
    while (
      parent?.expanded &&
      parent.indexOf(name) === undefined &&
      parent.nextCursor !== undefined &&
      parent.moreError === undefined &&
      isStillListingDirectories(parent.entries)
    ) {
      await (this.loads.get(parent)?.done ?? this.loadNextPage(parent));
    }
    return parent?.expanded && parent.entryNamed(name)?.kind === "directory"
      ? parent.childAt(name)
      : undefined;
  }

  private load(node: DirectoryNode): Promise<void> {
    const running = this.loads.get(node);
    if (running) {
      running.changedMeanwhile = true;
      return running.done;
    }
    return this.track(node, (signal) => this.reload(node, signal));
  }

  private loadNextPage(node: DirectoryNode): Promise<void> {
    return this.track(node, async (signal) => {
      try {
        const page = await this.bridge.readDirectory(
          { path: node.treePath, cursor: node.nextCursor },
          signal,
        );
        if (!signal.aborted) {
          node.moreError = undefined;
          node.appendPage(toContents(page));
          node.publishRowCount();
        }
      } catch (error) {
        if (!signal.aborted) {
          node.moreError = formatReadError(error);
        }
      }
      return true;
    });
  }

  private track(
    node: DirectoryNode,
    work: (signal: AbortSignal) => Promise<boolean>,
  ): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    const load: RunningLoad = {
      controller,
      changedMeanwhile: false,
      nextPageRequested: false,
      done: Promise.resolve(),
    };
    this.loads.set(node, load);
    load.done = (async () => {
      let contentsChanged = await work(signal);
      while (load.changedMeanwhile && !signal.aborted) {
        load.changedMeanwhile = false;
        if (contentsChanged) {
          this.onChange();
        }
        contentsChanged = (await this.reload(node, signal)) || contentsChanged;
      }
      if (signal.aborted) {
        return;
      }
      this.loads.delete(node);
      if (contentsChanged || load.nextPageRequested) {
        this.onChange();
      }
    })();
    return load.done;
  }

  private async reload(node: DirectoryNode, signal: AbortSignal): Promise<boolean> {
    let contents: DirectoryContents;
    try {
      contents = await this.readContents(node, signal);
    } catch (error) {
      if (!signal.aborted) {
        node.error = formatReadError(error);
        node.publishRowCount();
      }
      return true;
    }
    if (signal.aborted) {
      return false;
    }
    const showedNoError = node.error === undefined && node.moreError === undefined;
    const looksTheSame = showedNoError && node.hasSameContents(contents);
    this.applyContents(node, contents);
    return !looksTheSame;
  }

  private applyContents(node: DirectoryNode, contents: DirectoryContents): void {
    node.error = undefined;
    node.moreError = undefined;
    const removed = node.replaceContents(contents);
    const expansionLost = removed.some((child) => child.expanded);
    for (const child of removed) {
      this.collapse(child);
    }
    node.publishRowCount();
    if (expansionLost) {
      this.onExpansionChange();
    }
  }

  private async readContents(node: DirectoryNode, signal: AbortSignal): Promise<DirectoryContents> {
    const alreadyShown = node.entries?.length ?? 0;
    const firstPage = await this.bridge.readDirectory({ path: node.treePath }, signal);
    const entries = [...firstPage.entries];
    let { nextCursor } = firstPage;
    while (nextCursor !== undefined && entries.length < alreadyShown && !signal.aborted) {
      const page = await this.bridge.readDirectory(
        { path: node.treePath, cursor: nextCursor },
        signal,
      );
      entries.push(...page.entries);
      nextCursor = page.nextCursor;
    }
    return { ...toContents(firstPage), entries, nextCursor };
  }
}
