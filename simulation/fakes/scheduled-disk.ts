import path from "node:path";
import * as Effect from "effect/Effect";
import { toFileError, type DiskFiles } from "@irudd-text/authority";
import type { DeliveryScheduler } from "../engine/delivery-scheduler.ts";

const WATCHER_NOTIFICATIONS = "6 file watcher";
const DISK_OPERATION_LANE_PREFIX = "7 disk operation ";
const DISK_OPERATION_NUMBER_WIDTH = 6;

export class ScheduledDisk {
  readonly diskFiles: DiskFiles;
  private readonly scheduler: DeliveryScheduler;
  private readonly contents = new Map<string, string>();
  private readonly watchedFiles = new Map<string, Set<() => void>>();
  private readonly filesWithPendingNotification = new Set<string>();
  private nextOperationNumber = 0;

  constructor(scheduler: DeliveryScheduler) {
    this.scheduler = scheduler;
    this.diskFiles = {
      readBytes: (filePath) =>
        Effect.tryPromise({ try: () => this.readLater(filePath), catch: toFileError }),
      replaceContent: (filePath, serialized) =>
        Effect.tryPromise({
          try: () => this.replaceLater(filePath, serialized),
          catch: toFileError,
        }),
    };
  }

  contentOf(filePath: string): string | undefined {
    return this.contents.get(filePath);
  }

  writeNow(filePath: string, content: string): void {
    this.contents.set(filePath, content);
    this.notifyWatchers(filePath);
  }

  watchFile(filePath: string, onChange: () => void): () => void {
    const callbacks = this.watchedFiles.get(filePath) ?? new Set();
    callbacks.add(onChange);
    this.watchedFiles.set(filePath, callbacks);
    return () => {
      callbacks.delete(onChange);
    };
  }

  private readLater(filePath: string): Promise<Buffer> {
    const { lane, name } = this.nextOperation("read", filePath);
    return new Promise((resolve, reject) => {
      this.scheduler.enqueue(lane, {
        label: `${name} takes its copy`,
        deliver: () => {
          const content = this.contents.get(filePath);
          this.scheduler.enqueue(lane, {
            label: `${name} returns`,
            deliver: () => {
              if (content === undefined) {
                reject(new Error(`ENOENT: no such file, open '${filePath}'`));
              } else {
                resolve(Buffer.from(content, "utf8"));
              }
            },
          });
        },
      });
    });
  }

  private replaceLater(filePath: string, serialized: string): Promise<void> {
    const { lane, name } = this.nextOperation("write", filePath);
    return new Promise((resolve) => {
      this.scheduler.enqueue(lane, {
        label: `${name} replaces the file`,
        deliver: () => {
          this.writeNow(filePath, serialized);
          this.scheduler.enqueue(lane, {
            label: `${name} returns`,
            deliver: resolve,
          });
        },
      });
    });
  }

  private nextOperation(
    kind: "read" | "write",
    filePath: string,
  ): { readonly lane: string; readonly name: string } {
    const number = ++this.nextOperationNumber;
    return {
      lane: `${DISK_OPERATION_LANE_PREFIX}${String(number).padStart(DISK_OPERATION_NUMBER_WIDTH, "0")}`,
      name: `disk ${kind} ${number} of ${path.basename(filePath)}`,
    };
  }

  private notifyWatchers(filePath: string): void {
    if (this.filesWithPendingNotification.has(filePath)) {
      return;
    }
    this.filesWithPendingNotification.add(filePath);
    this.scheduler.enqueue(WATCHER_NOTIFICATIONS, {
      label: `watcher notices ${path.basename(filePath)}`,
      deliver: () => {
        this.filesWithPendingNotification.delete(filePath);
        for (const onChange of this.watchedFiles.get(filePath) ?? []) {
          onChange();
        }
      },
    });
  }
}
