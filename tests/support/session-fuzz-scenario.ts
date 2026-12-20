import { InvariantViolation } from "./fuzz-runner.ts";
import type { SessionFuzzAction } from "./session-fuzz-actions.ts";
import { SessionFuzzWorld } from "./session-fuzz-world.ts";

function describeFailure(error: unknown): string {
  if (error instanceof InvariantViolation) {
    return error.message;
  }
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

export async function runSessionScenario(
  actions: readonly SessionFuzzAction[],
): Promise<string | undefined> {
  let stepInProgress = "setup";
  let world: SessionFuzzWorld | undefined;
  try {
    world = await SessionFuzzWorld.create();
    for (const [index, action] of actions.entries()) {
      stepInProgress = `step ${index + 1} (${JSON.stringify(action)})`;
      await world.perform(action);
    }
    stepInProgress = "the final settle and save";
    await world.finish();
    return undefined;
  } catch (error) {
    const deliveries = world?.recentDeliveries() ?? [];
    return [
      `During ${stepInProgress}:`,
      describeFailure(error),
      "",
      "Order of actions and deliveries:",
      ...deliveries.map((label) => `  ${label}`),
    ].join("\n");
  } finally {
    await world?.dispose();
  }
}

export async function nameDeliveries(
  actions: readonly SessionFuzzAction[],
): Promise<readonly SessionFuzzAction[]> {
  const world = await SessionFuzzWorld.create();
  try {
    for (const action of actions) {
      await world.perform(action).catch(() => undefined);
    }
    return world.stepsWithNamedDeliveries();
  } finally {
    await world.dispose();
  }
}
