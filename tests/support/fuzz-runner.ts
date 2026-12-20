const SEED_VARIABLE = "IRUDD_FUZZ_SEED";
const RUN_COUNT_VARIABLE = "IRUDD_FUZZ_RUNS";
const FIRST_DEFAULT_SEED = 1;
const MAX_SHRINK_ATTEMPTS = 400;
const MINIMUM_TIMEOUT_MS = 30_000;
const TIMEOUT_PER_SEED_MS = 100;

export class InvariantViolation extends Error {}

export function requireInvariant(holds: boolean, describe: () => string): asserts holds {
  if (!holds) {
    throw new InvariantViolation(describe());
  }
}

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

export function fuzzSeeds(defaultRunCount: number): readonly number[] {
  const replaySeed = readWholeNumber(SEED_VARIABLE);
  if (replaySeed !== undefined) {
    return [replaySeed];
  }
  const runCount = readWholeNumber(RUN_COUNT_VARIABLE) ?? defaultRunCount;
  return Array.from({ length: runCount }, (_, index) => FIRST_DEFAULT_SEED + index);
}

export function fuzzTimeoutMs(seeds: readonly number[]): number {
  return Math.max(MINIMUM_TIMEOUT_MS, seeds.length * TIMEOUT_PER_SEED_MS);
}

export type ScenarioRun<Action> = (actions: readonly Action[]) => Promise<string | undefined>;

export async function findSmallestFailingActions<Action>(
  failingActions: readonly Action[],
  run: ScenarioRun<Action>,
): Promise<{ readonly actions: readonly Action[]; readonly failure: string }> {
  let smallest = failingActions;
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
  return { actions: smallest, failure };
}

export async function expectNoFailingSeed<Action>(options: {
  readonly testFile: string;
  readonly seeds: readonly number[];
  readonly generate: (seed: number) => readonly Action[];
  readonly run: ScenarioRun<Action>;
}): Promise<void> {
  for (const seed of options.seeds) {
    const actions = options.generate(seed);
    const failure = await options.run(actions);
    if (failure === undefined) {
      continue;
    }
    const shrunk = await findSmallestFailingActions(actions, options.run);
    throw new Error(
      [
        `Seed ${seed} broke a rule after shrinking ${actions.length} steps to ${shrunk.actions.length}.`,
        "",
        shrunk.failure,
        "",
        "Steps that reproduce it:",
        ...shrunk.actions.map((action, index) => `  ${index + 1}. ${JSON.stringify(action)}`),
        "",
        `Replay: ${SEED_VARIABLE}=${seed} vp test run ${options.testFile}`,
        `More seeds: ${RUN_COUNT_VARIABLE}=5000 vp test run ${options.testFile}`,
      ].join("\n"),
    );
  }
}
