import { describe, it } from "vite-plus/test";
import { generateAuthorityActions } from "./support/authority-fuzz-actions.ts";
import { runAuthorityScenario } from "./support/authority-fuzz-world.ts";
import { expectNoFailingSeed, fuzzSeeds, fuzzTimeoutMs } from "./support/fuzz-runner.ts";

const DEFAULT_SEED_COUNT = 100;
const STEPS_PER_SEED = 40;
const seeds = fuzzSeeds(DEFAULT_SEED_COUNT);

describe("authority rules under random orders of editing, saving, disk changes and restarts", () => {
  it(
    "keeps every rule after each step of every seeded scenario",
    async () => {
      await expectNoFailingSeed({
        testFile: "tests/authority-state-machine.test.ts",
        seeds,
        generate: (seed) => generateAuthorityActions(seed, STEPS_PER_SEED),
        run: runAuthorityScenario,
      });
    },
    fuzzTimeoutMs(seeds),
  );
});
