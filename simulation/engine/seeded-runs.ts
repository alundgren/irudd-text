const SEED_VARIABLE = "IRUDD_SIMULATION_SEED";
const RUN_COUNT_VARIABLE = "IRUDD_SIMULATION_RUNS";
const FIRST_DEFAULT_SEED = 1;
const MAX_SHRINK_ATTEMPTS = 400;
const MINIMUM_TIMEOUT_MS = 30_000;
const TIMEOUT_PER_SEED_MS = 100;

function readWholeNumber(variableName: string): number | undefined {
  const raw = process.env[variableName];
  if (raw === undefined || raw === "") {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${variableName} must be a whole number, got "${raw}".`);
  }
  return parsed;
}

export function seedsToRun(defaultRunCount: number): readonly number[] {
  const replaySeed = readWholeNumber(SEED_VARIABLE);
  if (replaySeed !== undefined) {
    return [replaySeed];
  }
  const runCount = readWholeNumber(RUN_COUNT_VARIABLE) ?? defaultRunCount;
  return Array.from({ length: runCount }, (_, index) => FIRST_DEFAULT_SEED + index);
}

export function timeoutForSeeds(seeds: readonly number[]): number {
  return Math.max(MINIMUM_TIMEOUT_MS, seeds.length * TIMEOUT_PER_SEED_MS);
}

export type ScenarioRun<Step> = (steps: readonly Step[]) => Promise<string | undefined>;

export async function findSmallestFailingSteps<Step>(
  failingSteps: readonly Step[],
  run: ScenarioRun<Step>,
): Promise<{ readonly steps: readonly Step[]; readonly failure: string }> {
  let smallest = failingSteps;
  let failure =
    (await run(smallest)) ?? "The failure did not repeat when the scenario was replayed.";
  let attempts = 0;
  let chunkLength = Math.max(1, Math.floor(smallest.length / 2));

  while (chunkLength >= 1 && attempts < MAX_SHRINK_ATTEMPTS) {
    let removedSomething = false;
    for (let start = 0; start < smallest.length && attempts < MAX_SHRINK_ATTEMPTS;) {
      const candidate = [...smallest.slice(0, start), ...smallest.slice(start + chunkLength)];
      attempts++;
      const candidateFailure = await run(candidate);
      if (candidateFailure === undefined) {
        start += chunkLength;
      } else {
        smallest = candidate;
        failure = candidateFailure;
        removedSomething = true;
      }
    }
    if (!removedSomething) {
      chunkLength = Math.floor(chunkLength / 2);
    }
  }
  return { steps: smallest, failure };
}

export async function expectNoFailingSeed<Step>(options: {
  readonly testFile: string;
  readonly seeds: readonly number[];
  readonly generate: (seed: number) => readonly Step[];
  readonly run: ScenarioRun<Step>;
}): Promise<void> {
  for (const seed of options.seeds) {
    const steps = options.generate(seed);
    const failure = await options.run(steps);
    if (failure === undefined) {
      continue;
    }
    const shrunk = await findSmallestFailingSteps(steps, options.run);
    throw new Error(
      [
        `Seed ${seed} broke a rule after shrinking ${steps.length} steps to ${shrunk.steps.length}.`,
        "",
        shrunk.failure,
        "",
        "Steps that reproduce it:",
        ...shrunk.steps.map((step, index) => `  ${index + 1}. ${JSON.stringify(step)}`),
        "",
        `Replay: ${SEED_VARIABLE}=${seed} vp test run ${options.testFile}`,
        `More seeds: ${RUN_COUNT_VARIABLE}=5000 vp test run ${options.testFile}`,
      ].join("\n"),
    );
  }
}
