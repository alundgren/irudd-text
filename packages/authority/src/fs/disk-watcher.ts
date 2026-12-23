import fs from "node:fs";
import path from "node:path";
import { comparablePath } from "./uri.ts";

const DEFAULT_DEBOUNCE_MS = 50;

interface DirectoryWatchEntry {
  readonly watcher: fs.FSWatcher;
  readonly files: Map<string, Set<() => void>>;
}

export class DiskWatcher {
  private readonly directories = new Map<string, DirectoryWatchEntry>();
  private readonly pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly debounceMs: number;

  constructor(options?: { readonly debounceMs?: number | undefined }) {
    this.debounceMs = options?.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  watchFile(filePath: string, onChange: () => void): () => void {
    const resolved = path.resolve(filePath);
    const directoryPath = path.dirname(resolved);
    const directoryKey = comparablePath(directoryPath);
    const fileKey = comparablePath(resolved);

    let entry = this.directories.get(directoryKey);
    if (!entry) {
      const files = new Map<string, Set<() => void>>();
      const watcher = fs.watch(directoryPath, { persistent: false }, (_eventType, changedName) => {
        if (typeof changedName !== "string") {
          for (const targetKey of files.keys()) {
            this.scheduleNotify(targetKey, files.get(targetKey));
          }
          return;
        }
        const targetKey = this.keyForName(directoryPath, changedName);
        this.scheduleNotify(targetKey, files.get(targetKey));
      });
      watcher.on("error", () => undefined);
      entry = { watcher, files };
      this.directories.set(directoryKey, entry);
    }

    let callbacks = entry.files.get(fileKey);
    if (!callbacks) {
      callbacks = new Set();
      entry.files.set(fileKey, callbacks);
    }
    callbacks.add(onChange);

    return () => {
      const currentEntry = this.directories.get(directoryKey);
      if (!currentEntry) {
        return;
      }
      const currentCallbacks = currentEntry.files.get(fileKey);
      currentCallbacks?.delete(onChange);
      if (currentCallbacks && currentCallbacks.size === 0) {
        currentEntry.files.delete(fileKey);
        const timer = this.pendingTimers.get(fileKey);
        if (timer) {
          clearTimeout(timer);
          this.pendingTimers.delete(fileKey);
        }
      }
      if (currentEntry.files.size === 0) {
        currentEntry.watcher.close();
        this.directories.delete(directoryKey);
      }
    };
  }

  close(): void {
    for (const timer of this.pendingTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();
    for (const entry of this.directories.values()) {
      entry.watcher.close();
    }
    this.directories.clear();
  }

  private keyForName(directoryPath: string, fileName: string): string {
    return comparablePath(path.join(directoryPath, fileName));
  }

  private scheduleNotify(fileKey: string, callbacks: Set<() => void> | undefined): void {
    if (!callbacks || callbacks.size === 0) {
      return;
    }
    const existingTimer = this.pendingTimers.get(fileKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      this.pendingTimers.delete(fileKey);
      for (const callback of callbacks) {
        callback();
      }
    }, this.debounceMs);
    this.pendingTimers.set(fileKey, timer);
  }
}
