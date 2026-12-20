import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

let stdoutErrorGuardInstalled = false;

function ensureStdoutErrorGuard(): void {
  if (stdoutErrorGuardInstalled) {
    return;
  }
  stdoutErrorGuardInstalled = true;
  process.stdout.on("error", () => undefined);
}

function writeChunkToStream(
  target: NodeJS.WriteStream,
  chunk: string | Uint8Array,
): Effect.Effect<void, PlatformError.PlatformError> {
  return Effect.callback<void, PlatformError.PlatformError>((resume) => {
    const ok = target.write(chunk, (error) => {
      if (error) {
        resume(
          Effect.fail(
            PlatformError.systemError({
              _tag: "Unknown",
              module: "Stdio",
              method: "write",
              cause: error,
            }),
          ),
        );
      }
    });
    if (ok) {
      resume(Effect.void);
      return;
    }
    const onDrain = (): void => {
      target.removeListener("error", onError);
      resume(Effect.void);
    };
    const onError = (error: Error): void => {
      target.removeListener("drain", onDrain);
      resume(
        Effect.fail(
          PlatformError.systemError({
            _tag: "Unknown",
            module: "Stdio",
            method: "write",
            cause: error,
          }),
        ),
      );
    };
    target.once("drain", onDrain);
    target.once("error", onError);
  });
}

function makeStdinStream(): Stream.Stream<Uint8Array, PlatformError.PlatformError> {
  return Stream.callback<Uint8Array, PlatformError.PlatformError>((queue) =>
    Effect.gen(function* () {
      const onData = (chunk: Buffer | string): void => {
        const bytes =
          typeof chunk === "string" ? Buffer.from(chunk, "utf8") : new Uint8Array(chunk);
        Queue.offerUnsafe(queue, bytes);
      };
      const onEnd = (): void => {
        Queue.endUnsafe(queue);
      };
      const onError = (error: Error): void => {
        Queue.failCauseUnsafe(
          queue,
          Cause.fail(
            PlatformError.systemError({
              _tag: "Unknown",
              module: "Stdio",
              method: "read",
              cause: error,
            }),
          ),
        );
      };
      process.stdin.on("data", onData);
      process.stdin.once("end", onEnd);
      process.stdin.once("error", onError);
      process.stdin.resume();

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          process.stdin.removeListener("data", onData);
          process.stdin.removeListener("end", onEnd);
          process.stdin.removeListener("error", onError);
          process.stdin.pause();
        }),
      );
    }),
  );
}

export const NodeStdioLayer: Layer.Layer<Stdio.Stdio> = Layer.sync(Stdio.Stdio, () => {
  ensureStdoutErrorGuard();
  return Stdio.make({
    args: Effect.sync(() => process.argv.slice(2)),
    stdinIsTerminal: Effect.sync(() => Boolean(process.stdin.isTTY)),
    stdoutIsTerminal: Effect.sync(() => Boolean(process.stdout.isTTY)),
    stderrIsTerminal: Effect.sync(() => Boolean(process.stderr.isTTY)),
    stdin: makeStdinStream(),
    stdout: () => Sink.forEach((chunk) => writeChunkToStream(process.stdout, chunk)),
    stderr: () => Sink.forEach((chunk) => writeChunkToStream(process.stderr, chunk)),
  });
});
