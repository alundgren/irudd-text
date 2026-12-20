import { describe, expect, it } from "vite-plus/test";
import { runSessionScenario } from "./support/session-fuzz-scenario.ts";
import { SESSION_TIMING_CASES } from "./support/session-timing-cases.ts";

describe("message and disk orders that once broke the window, replayed step by step", () => {
  it.each(SESSION_TIMING_CASES)("$name", async ({ steps }) => {
    expect(await runSessionScenario(steps)).toBeUndefined();
  });
});
