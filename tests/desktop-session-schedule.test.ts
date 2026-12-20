import { describe, it } from "vite-plus/test";
import {
  expectNoFailingSeed,
  seedsToRun,
  timeoutForSeeds,
} from "../simulation/engine/seeded-runs.ts";
import { runWindowScenario } from "../simulation/window/scenario.ts";
import { generateWindowSteps } from "../simulation/window/steps.ts";

const DEFAULT_SEED_COUNT = 100;
const STEPS_PER_SEED = 80;
const seeds = seedsToRun(DEFAULT_SEED_COUNT);

describe("window, authority and agent under random message and disk timing", () => {
  it(
    "agree with each other once everything is delivered, for every seeded schedule",
    async () => {
      await expectNoFailingSeed({
        testFile: "tests/desktop-session-schedule.test.ts",
        seeds,
        generate: (seed) => generateWindowSteps(seed, STEPS_PER_SEED),
        run: runWindowScenario,
      });
    },
    timeoutForSeeds(seeds),
  );
});
