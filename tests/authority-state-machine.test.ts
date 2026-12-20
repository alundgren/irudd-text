import { describe, it } from "vite-plus/test";
import { generateAuthoritySteps } from "../simulation/authority/steps.ts";
import { runAuthorityScenario } from "../simulation/authority/world.ts";
import {
  expectNoFailingSeed,
  seedsToRun,
  timeoutForSeeds,
} from "../simulation/engine/seeded-runs.ts";

const DEFAULT_SEED_COUNT = 100;
const STEPS_PER_SEED = 40;
const seeds = seedsToRun(DEFAULT_SEED_COUNT);

describe("authority rules under random orders of editing, saving, disk changes and restarts", () => {
  it(
    "keeps every rule after each step of every seeded scenario",
    async () => {
      await expectNoFailingSeed({
        testFile: "tests/authority-state-machine.test.ts",
        seeds,
        generate: (seed) => generateAuthoritySteps(seed, STEPS_PER_SEED),
        run: runAuthorityScenario,
      });
    },
    timeoutForSeeds(seeds),
  );
});
