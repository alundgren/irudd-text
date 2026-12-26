const TRY_AGAIN_AFTER_MS = 500;
const LOOK_EVERY_MS = 20;

export async function changeUntilSeen(
  change: () => Promise<unknown>,
  isSeen: () => boolean | Promise<boolean>,
): Promise<void> {
  for (;;) {
    await change();
    const tryAgainAt = performance.now() + TRY_AGAIN_AFTER_MS;
    while (performance.now() < tryAgainAt) {
      if (await isSeen()) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
    }
  }
}
