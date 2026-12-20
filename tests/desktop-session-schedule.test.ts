import { describe, it } from "vite-plus/test";
import { expectNoFailingSeed, fuzzSeeds, fuzzTimeoutMs } from "./support/fuzz-runner.ts";
import { generateSessionActions } from "./support/session-fuzz-actions.ts";
import { runSessionScenario } from "./support/session-fuzz-scenario.ts";

const DEFAULT_SEED_COUNT = 100;
const STEPS_PER_SEED = 80;
const seeds = fuzzSeeds(DEFAULT_SEED_COUNT);

describe("window, authority and agent under random message and disk timing", () => {
  it(
    "agree with each other once everything is delivered, for every seeded schedule",
    async () => {
      await expectNoFailingSeed({
        testFile: "tests/desktop-session-schedule.test.ts",
        seeds,
        generate: (seed) => generateSessionActions(seed, STEPS_PER_SEED),
        run: runSessionScenario,
      });
    },
    fuzzTimeoutMs(seeds),
  );
});
