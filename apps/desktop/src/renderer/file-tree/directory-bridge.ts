import type { ReadDirectoryResult } from "@irudd-text/authority";
import {
  CANCELLED_IPC_RESULT_TAG,
  type CancelledIpcResult,
  type DesktopBridge,
  type ForwardedCallOptions,
} from "../../ipc.contract.ts";
import type { DirectoryReaderBridge } from "./file-tree-model.ts";

const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']*': (?:\w+: )?/;

interface DirectoryCalls {
  readonly readDirectory: (
    params: Parameters<DesktopBridge["readDirectory"]>[0],
    options?: ForwardedCallOptions,
  ) => Promise<ReadDirectoryResult | CancelledIpcResult>;
  readonly watchDirectory: DirectoryReaderBridge["watchDirectory"];
  readonly unwatchDirectory: DirectoryReaderBridge["unwatchDirectory"];
  readonly cancelAuthorityCall: DesktopBridge["cancelAuthorityCall"];
}

function withoutIpcPrefix(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(message.replace(IPC_ERROR_PREFIX, ""), { cause: error });
}

function isCancelledIpcResult(value: unknown): value is CancelledIpcResult {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Partial<CancelledIpcResult>)[CANCELLED_IPC_RESULT_TAG] === true
  );
}

export function createDirectoryBridge(calls: DirectoryCalls): DirectoryReaderBridge {
  const cancellationPrefix = `tree-${Math.random().toString(36).slice(2, 10)}`;
  let readCount = 0;
  return {
    watchDirectory: (params) => calls.watchDirectory(params),
    unwatchDirectory: (params) => calls.unwatchDirectory(params),
    readDirectory: async (params, signal) => {
      signal?.throwIfAborted();
      const cancellationId = `${cancellationPrefix}-${++readCount}`;
      const cancel = (): void => {
        void calls.cancelAuthorityCall(cancellationId).catch(() => undefined);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const result = await calls.readDirectory(params, { cancellationId });
        if (isCancelledIpcResult(result)) {
          throw new DOMException("Request cancelled.", "AbortError");
        }
        return result;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          throw error;
        }
        throw withoutIpcPrefix(error);
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    },
  };
}
