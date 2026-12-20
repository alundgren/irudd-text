import { vi } from "vite-plus/test";

const CLOCK_START_MS = Date.UTC(2026, 0, 1);

export interface SimulatedClock {
  readonly advance: (milliseconds: number) => void;
  readonly stop: () => void;
}

export function startSimulatedClock(): SimulatedClock {
  vi.useFakeTimers({ toFake: ["Date"] });
  let nowMs = CLOCK_START_MS;
  return {
    advance: (milliseconds) => {
      nowMs += milliseconds;
      vi.setSystemTime(nowMs);
    },
    stop: () => {
      vi.useRealTimers();
    },
  };
}
