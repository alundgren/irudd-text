import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuthorityService } from "@irudd-text/authority";
import { DeliveryScheduler, waitForPendingWork } from "../engine/delivery-scheduler.ts";
import { ScheduledDisk } from "../fakes/scheduled-disk.ts";

export interface AuthorityOnScheduledDisk {
  readonly authority: AuthorityService;
  readonly scheduler: DeliveryScheduler;
  readonly disk: ScheduledDisk;
  readonly pathOf: (fileName: string) => string;
  readonly deliver: (...labels: readonly string[]) => Promise<void>;
  readonly deliverEverything: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

export async function startAuthorityOnScheduledDisk(
  files: Readonly<Record<string, string>>,
): Promise<AuthorityOnScheduledDisk> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-simulation-")));
  const pathOf = (fileName: string): string => path.join(root, fileName);
  const scheduler = new DeliveryScheduler();
  const disk = new ScheduledDisk(scheduler);
  for (const [fileName, content] of Object.entries(files)) {
    disk.writeNow(pathOf(fileName), content);
  }
  const authority = new AuthorityService({
    stateDir: path.join(root, "state"),
    diskFiles: disk.diskFiles,
    watchFile: (watchedPath, onChange) => disk.watchFile(watchedPath, onChange),
  });

  const deliverEverything = async (): Promise<void> => {
    for (;;) {
      await waitForPendingWork();
      if (scheduler.deliverOldestReady() === undefined) {
        return;
      }
    }
  };

  return {
    authority,
    scheduler,
    disk,
    pathOf,
    deliver: async (...labels) => {
      for (const label of labels) {
        await waitForPendingWork();
        if (scheduler.deliverOldestReadyLabelled(label) === undefined) {
          throw new Error(
            `"${label}" is not waiting. Waiting now: ${scheduler.readyLabels().join(", ")}`,
          );
        }
      }
      await waitForPendingWork();
    },
    deliverEverything,
    dispose: async () => {
      await Promise.all([authority.close(), deliverEverything()]);
      await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}
