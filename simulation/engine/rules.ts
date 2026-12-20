export class BrokenRule extends Error {}

export function requireRule(holds: boolean, describe: () => string): asserts holds {
  if (!holds) {
    throw new BrokenRule(describe());
  }
}

export function quote(text: string | undefined): string {
  return text === undefined ? "nothing" : JSON.stringify(text);
}

export function describeFailure(error: unknown): string {
  if (error instanceof BrokenRule) {
    return error.message;
  }
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
