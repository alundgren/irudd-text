import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { AuthorityService } from "@irudd-text/authority";
import { HUMAN_ACTOR_ID } from "@irudd-text/core";
import { EditorController } from "@irudd-text/editor-view";

const LARGE_FILE_LINE = "a line of ordinary text that fills about sixty characters..\n";
const LARGE_FILE_LENGTH = 10_000_000;
const KEYSTROKES = 300;
const KEYSTROKE_BUDGET_MS = 4;

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function median(values: readonly number[]): number {
  return [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)]!;
}

async function openLargeFile(): Promise<{
  readonly authority: AuthorityService;
  readonly stateDir: string;
  readonly filePath: string;
  readonly content: string;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-large-"));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, "large.txt");
  const content = LARGE_FILE_LINE.repeat(Math.ceil(LARGE_FILE_LENGTH / LARGE_FILE_LINE.length));
  await fs.writeFile(filePath, content, "utf8");
  const stateDir = path.join(root, "state");
  const authority = new AuthorityService({ stateDir, enableDiskWatcher: false });
  return { authority, stateDir, filePath, content };
}

describe("typing in a 10 MB file", () => {
  it("costs a fraction of a frame per keystroke and loses nothing in a crash", async () => {
    const { authority, stateDir, filePath, content } = await openLargeFile();
    const { uri, rev } = await authority.openFile(filePath);
    const controller = new EditorController({
      uri,
      content,
      rev,
      sessionPrefix: "typing",
      onSendEdit: (edit) => {
        authority.applyRawChanges({ uri, actorId: HUMAN_ACTOR_ID, ...edit });
      },
      onRequestResync: () => {
        throw new Error("The window lost track of the authority.");
      },
    });
    cleanups.push(
      authority.subscribe((event) => {
        if (event.kind === "buffer_committed") {
          queueMicrotask(() => controller.receiveAuthorityCommit(event));
        }
      }),
    );
    controller.moveToLineColumn(80_000, 10);

    const costs: number[] = [];
    for (let index = 0; index < KEYSTROKES; index++) {
      const startedAt = performance.now();
      if (index % 5 === 4) {
        controller.deleteBackward();
      } else {
        controller.replaceSelection("x");
      }
      await controller.whenSettled();
      costs.push(performance.now() - startedAt);
    }
    const typed = controller.text.toString();
    await authority.close();

    const afterCrash = new AuthorityService({ stateDir, enableDiskWatcher: false });
    cleanups.push(() => afterCrash.close());
    const reopened = await afterCrash.openFile(filePath);

    expect(median(costs)).toBeLessThan(KEYSTROKE_BUDGET_MS);
    expect(typed.length).toBe(content.length + (KEYSTROKES / 5) * 3);
    expect(reopened.recoveredFromStore).toBe(true);
    expect(afterCrash.getBufferSnapshot(uri)?.content === typed).toBe(true);
  });
});
