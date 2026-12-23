import { CANCELLED_IPC_RESULT_TAG, type CancelledIpcResult } from "../ipc.contract.ts";

const MAX_CANCELLATION_ID_LENGTH = 128;

function isValidCancellationId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= MAX_CANCELLATION_ID_LENGTH
  );
}

function readCancellationId(callOptions: unknown): string | undefined {
  if (typeof callOptions !== "object" || callOptions === null) {
    return undefined;
  }
  const { cancellationId } = callOptions as { readonly cancellationId?: unknown };
  return isValidCancellationId(cancellationId) ? cancellationId : undefined;
}

function isCancelledError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const { code, name } = error as { readonly code?: unknown; readonly name?: unknown };
  return code === "request_cancelled" || name === "AbortError";
}

export class CancellableCalls {
  private readonly running = new Map<string, AbortController>();

  async run<Result>(
    callOptions: unknown,
    start: (signal: AbortSignal | undefined) => Promise<Result>,
  ): Promise<Result | CancelledIpcResult> {
    const cancellationId = readCancellationId(callOptions);
    if (cancellationId === undefined) {
      return start(undefined);
    }
    const controller = new AbortController();
    this.running.set(cancellationId, controller);
    try {
      return await start(controller.signal);
    } catch (error) {
      if (controller.signal.aborted || isCancelledError(error)) {
        return { [CANCELLED_IPC_RESULT_TAG]: true };
      }
      throw error;
    } finally {
      this.running.delete(cancellationId);
    }
  }

  cancel(cancellationId: unknown): void {
    if (!isValidCancellationId(cancellationId)) {
      return;
    }
    this.running.get(cancellationId)?.abort();
  }
}
