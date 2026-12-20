import { describe, expect, it } from "vite-plus/test";
import { runWindowScenario } from "../simulation/window/scenario.ts";
import { WINDOW_TIMING_CASES } from "../simulation/window/timing-cases.ts";

describe("message and disk orders that once broke the window, replayed step by step", () => {
  it.each(WINDOW_TIMING_CASES)("$name", async ({ steps }) => {
    expect(await runWindowScenario(steps)).toBeUndefined();
  });
});
