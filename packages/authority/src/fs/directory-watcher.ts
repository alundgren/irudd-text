import fs from "node:fs";
import path from "node:path";
import { TEMPORARY_FILE_PREFIX } from "./file-io.ts";

const DEFAULT_DIRECTORY_DEBOUNCE_MS = 75;

interface WatchedDirectoryTarget {
  readonly canonicalPath: string;
  readonly callbacks: Set<() => void>;
}

interface RootWatchEntry {
  readonly rootPath: string;
  readonly watcher: fs.FSWatcher;
  readonly targets: Map<string, WatchedDirectoryTarget>;
}

interface DirectWatchEntry {
  readonly watcher: fs.FSWatcher;
  readonly target: WatchedDirectoryTarget;
}

function normalizeComparisonPath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function supportsNativeRecursiveWatch(): boolean {
  return process.platform === "win32" || process.platform === "darwin";
}

function isSameOrChildPath(rootKey: string, candidateKey: string): boolean {
  if (candidateKey === rootKey) {
    return true;
  }
  const prefix = rootKey.endsWith(path.sep) ? rootKey : `${rootKey}${path.sep}`;
  return candidateKey.startsWith(prefix);
}

function rootTimerKey(rootKey: string, dirKey: string): string {
  return `root:${rootKey}:${dirKey}`;
}

function directTimerKey(dirKey: string): string {
  return `direct:${dirKey}`;
}

export class DirectoryWatcher {
  private readonly rootWatches = new Map<string, RootWatchEntry>();
  private readonly directWatches = new Map<string, DirectWatchEntry>();
  private readonly pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly debounceMs: number;

  constructor(options?: { readonly debounceMs?: number | undefined }) {
    this.debounceMs = options?.debounceMs ?? DEFAULT_DIRECTORY_DEBOUNCE_MS;
  }

  watchDirectory(directoryPath: string, onChange: () => void, rootPath?: string): () => void {
    const resolvedDir = path.resolve(directoryPath);
    const dirKey = normalizeComparisonPath(resolvedDir);

    if (rootPath !== undefined && supportsNativeRecursiveWatch()) {
      const resolvedRoot = path.resolve(rootPath);
      const rootKey = normalizeComparisonPath(resolvedRoot);
      if (isSameOrChildPath(rootKey, dirKey)) {
        return this.watchUnderRoot(resolvedRoot, rootKey, resolvedDir, dirKey, onChange);
      }
    }

    return this.watchDirectly(resolvedDir, dirKey, onChange);
  }

  close(): void {
    for (const timer of this.pendingTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();
    for (const entry of this.rootWatches.values()) {
      entry.watcher.close();
    }
    this.rootWatches.clear();
    for (const entry of this.directWatches.values()) {
      entry.watcher.close();
    }
    this.directWatches.clear();
  }

  private watchUnderRoot(
    resolvedRoot: string,
    rootKey: string,
    resolvedDir: string,
    dirKey: string,
    onChange: () => void,
  ): () => void {
    let rootEntry = this.rootWatches.get(rootKey);
    if (!rootEntry) {
      const targets = new Map<string, WatchedDirectoryTarget>();
      const watcher = fs.watch(
        resolvedRoot,
        { recursive: true, persistent: false },
        (eventType, changedRelative) => {
          this.handleRootEvent(resolvedRoot, rootKey, targets, eventType, changedRelative);
        },
      );
      watcher.on("error", () => {
        for (const [targetKey, target] of targets) {
          this.scheduleNotify(rootTimerKey(rootKey, targetKey), target.callbacks);
        }
      });
      rootEntry = { rootPath: resolvedRoot, watcher, targets };
      this.rootWatches.set(rootKey, rootEntry);
    }

    let target = rootEntry.targets.get(dirKey);
    if (!target) {
      target = { canonicalPath: resolvedDir, callbacks: new Set() };
      rootEntry.targets.set(dirKey, target);
    }
    target.callbacks.add(onChange);

    return () => {
      const currentRoot = this.rootWatches.get(rootKey);
      if (!currentRoot) {
        return;
      }
      const currentTarget = currentRoot.targets.get(dirKey);
      currentTarget?.callbacks.delete(onChange);
      if (currentTarget && currentTarget.callbacks.size === 0) {
        currentRoot.targets.delete(dirKey);
        this.clearPendingTimer(rootTimerKey(rootKey, dirKey));
      }
      if (currentRoot.targets.size === 0) {
        currentRoot.watcher.close();
        this.rootWatches.delete(rootKey);
      }
    };
  }

  private watchDirectly(resolvedDir: string, dirKey: string, onChange: () => void): () => void {
    let entry = this.directWatches.get(dirKey);
    if (!entry) {
      const target: WatchedDirectoryTarget = {
        canonicalPath: resolvedDir,
        callbacks: new Set(),
      };
      const watcher = fs.watch(resolvedDir, { persistent: false }, (eventType, changedName) => {
        if (process.platform === "win32" && eventType === "change") {
          return;
        }
        if (typeof changedName === "string" && changedName.startsWith(TEMPORARY_FILE_PREFIX)) {
          return;
        }
        this.scheduleNotify(directTimerKey(dirKey), target.callbacks);
      });
      watcher.on("error", () => {
        this.scheduleNotify(directTimerKey(dirKey), target.callbacks);
      });
      entry = { watcher, target };
      this.directWatches.set(dirKey, entry);
    }

    entry.target.callbacks.add(onChange);

    return () => {
      const current = this.directWatches.get(dirKey);
      if (!current) {
        return;
      }
      current.target.callbacks.delete(onChange);
      if (current.target.callbacks.size === 0) {
        current.watcher.close();
        this.directWatches.delete(dirKey);
        this.clearPendingTimer(directTimerKey(dirKey));
      }
    };
  }

  private handleRootEvent(
    rootPath: string,
    rootKey: string,
    targets: Map<string, WatchedDirectoryTarget>,
    eventType: fs.WatchEventType,
    changedRelative: string | Buffer | null,
  ): void {
    if (typeof changedRelative !== "string" || changedRelative.length === 0) {
      for (const [targetKey, target] of targets) {
        this.scheduleNotify(rootTimerKey(rootKey, targetKey), target.callbacks);
      }
      return;
    }
    if (process.platform === "win32" && eventType === "change") {
      return;
    }
    const changedFullPath = path.join(rootPath, changedRelative);
    if (path.basename(changedFullPath).startsWith(TEMPORARY_FILE_PREFIX)) {
      return;
    }
    const changedKey = normalizeComparisonPath(changedFullPath);
    const parentKey = normalizeComparisonPath(path.dirname(changedFullPath));

    const parentTarget = targets.get(parentKey);
    if (parentTarget) {
      this.scheduleNotify(rootTimerKey(rootKey, parentKey), parentTarget.callbacks);
    }
    if (changedKey !== parentKey) {
      const exactTarget = targets.get(changedKey);
      if (exactTarget) {
        this.scheduleNotify(rootTimerKey(rootKey, changedKey), exactTarget.callbacks);
      }
    }
  }

  private clearPendingTimer(key: string): void {
    const timer = this.pendingTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.pendingTimers.delete(key);
    }
  }

  private scheduleNotify(key: string, callbacks: Set<() => void>): void {
    if (callbacks.size === 0) {
      return;
    }
    this.clearPendingTimer(key);
    const timer = setTimeout(() => {
      this.pendingTimers.delete(key);
      for (const callback of Array.from(callbacks)) {
        callback();
      }
    }, this.debounceMs);
    this.pendingTimers.set(key, timer);
  }
}
