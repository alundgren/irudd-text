import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";
import { requestCancelled, type AuthorityError } from "../authority-error.ts";

export class BackgroundWork {
  private readonly scope: Scope.Closeable;

  constructor(scope: Scope.Closeable) {
    this.scope = scope;
  }

  run<Result>(operation: Effect.Effect<Result, AuthorityError>): Promise<Result> {
    return Effect.runPromise(this.start(operation).pipe(Effect.flatMap(Fiber.join)));
  }

  async runCancellable<Result>(
    operation: Effect.Effect<Result, AuthorityError>,
    signal: AbortSignal | undefined,
  ): Promise<Result> {
    const work = this.start(operation).pipe(
      Effect.flatMap((fiber) =>
        Fiber.join(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber))),
      ),
    );
    try {
      return await Effect.runPromise(work, { signal });
    } catch (error) {
      throw signal?.aborted ? requestCancelled() : error;
    }
  }

  private start<Result>(operation: Effect.Effect<Result, AuthorityError>) {
    return Effect.forkIn(operation, this.scope, { startImmediately: true });
  }
}
