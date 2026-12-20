import { describeFailure } from "../engine/rules.ts";
import type { WindowStep } from "./steps.ts";
import { WindowWorld } from "./world.ts";

export async function runWindowScenario(steps: readonly WindowStep[]): Promise<string | undefined> {
  let stepInProgress = "setup";
  let world: WindowWorld | undefined;
  try {
    world = await WindowWorld.create();
    for (const [index, step] of steps.entries()) {
      stepInProgress = `step ${index + 1} (${JSON.stringify(step)})`;
      await world.perform(step);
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

export async function nameDeliveries(steps: readonly WindowStep[]): Promise<readonly WindowStep[]> {
  const world = await WindowWorld.create();
  try {
    for (const step of steps) {
      await world.perform(step).catch(() => undefined);
    }
    return world.stepsWithNamedDeliveries();
  } finally {
    await world.dispose();
  }
}
