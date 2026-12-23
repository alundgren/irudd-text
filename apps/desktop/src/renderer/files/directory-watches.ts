import type { DirectoryNode } from "./directory-node.ts";

export interface WatchDirectoryResult {
  readonly path: string;
}

export interface DirectoryWatchBridge {
  readonly watchDirectory: (params: {
    readonly path: string;
    readonly rootPath?: string | undefined;
  }) => Promise<WatchDirectoryResult | void>;
  readonly unwatchDirectory: (params: { readonly path: string }) => Promise<void>;
}

interface Watch {
  started: boolean;
  canonicalPath: string | undefined;
}

function normalizedWatchKey(targetPath: string): string {
  const normalized = targetPath.replace(/\\/g, "/");
  return normalized === "/" ? "/" : normalized.replace(/\/+$/, "");
}

export class DirectoryWatches {
  private readonly bridge: DirectoryWatchBridge;
  private readonly watches = new Map<DirectoryNode, Watch>();
  private readonly pendingReleases = new Map<string, string>();
  private pendingStarts = 0;

  constructor(bridge: DirectoryWatchBridge) {
    this.bridge = bridge;
  }

  start(node: DirectoryNode, rootPath: string): void {
    if (this.watches.has(node)) {
      return;
    }
    const watch: Watch = { started: false, canonicalPath: undefined };
    this.watches.set(node, watch);
    this.pendingStarts++;
    void this.bridge
      .watchDirectory({ path: node.treePath, rootPath })
      .then(
        (result) => {
          watch.canonicalPath = result ? result.path : undefined;
        },
        () => undefined,
      )
      .then(() => {
        watch.started = true;
        this.pendingStarts--;
        if (this.watches.get(node) !== watch) {
          this.queueRelease(node, watch);
        }
        this.flushPendingReleases();
      });
  }

  stop(node: DirectoryNode): void {
    const watch = this.watches.get(node);
    this.watches.delete(node);
    if (watch?.started) {
      this.queueRelease(node, watch);
      this.flushPendingReleases();
    }
  }

  stopAll(): void {
    for (const node of this.watches.keys()) {
      this.stop(node);
    }
  }

  private resolvedPath(node: DirectoryNode, watch: Watch): string {
    return watch.canonicalPath ?? node.canonicalPath;
  }

  private queueRelease(node: DirectoryNode, watch: Watch): void {
    const targetPath = this.resolvedPath(node, watch);
    this.pendingReleases.set(normalizedWatchKey(targetPath), targetPath);
  }

  private flushPendingReleases(): void {
    if (this.pendingStarts > 0 || this.pendingReleases.size === 0) {
      return;
    }
    const activeKeys = new Set<string>();
    for (const [stillNode, stillWatch] of this.watches.entries()) {
      activeKeys.add(normalizedWatchKey(this.resolvedPath(stillNode, stillWatch)));
    }
    const toRelease = [...this.pendingReleases.entries()];
    this.pendingReleases.clear();
    for (const [key, targetPath] of toRelease) {
      if (!activeKeys.has(key)) {
        void this.bridge.unwatchDirectory({ path: targetPath }).catch(() => undefined);
      }
    }
  }
}
