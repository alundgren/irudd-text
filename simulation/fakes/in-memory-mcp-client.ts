import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import type { LocalIpcEndpoint, T3Chat } from "@irudd-text/authority";
import { createMcpStdioServerLayer } from "@irudd-text/mcp-bridge";

export interface JsonRpcMessage {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | undefined;
  readonly result?: Record<string, unknown> | undefined;
  readonly error?: { readonly code: number; readonly message: string } | undefined;
}

export interface InMemoryMcpClient {
  readonly request: (method: string, params?: unknown) => Promise<JsonRpcMessage>;
  readonly notify: (method: string, params?: unknown) => Promise<void>;
  readonly close: () => Promise<void>;
}

export async function createInMemoryStdioMcpClient(
  endpoint: LocalIpcEndpoint,
  t3Chat?: T3Chat,
  workingFolder?: string,
): Promise<InMemoryMcpClient> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const stdinQueue = Effect.runSync(Queue.unbounded<Uint8Array, Cause.Done>());
  const responses = new Map<number, (message: JsonRpcMessage) => void>();
  let stdoutBuffer = "";
  let nextId = 1;

  const stdioLayer = Stdio.layerTest({
    stdin: Stream.fromQueue(stdinQueue),
    stdout: () =>
      Sink.forEach((chunk) =>
        Effect.sync(() => {
          stdoutBuffer += typeof chunk === "string" ? chunk : decoder.decode(chunk);
          let newlineIndex = stdoutBuffer.indexOf("\n");
          while (newlineIndex >= 0) {
            const line = stdoutBuffer.slice(0, newlineIndex).trim();
            stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
            if (line.length > 0) {
              const parsed = JSON.parse(line) as JsonRpcMessage;
              if (typeof parsed.id === "number") {
                const resolver = responses.get(parsed.id);
                if (resolver) {
                  responses.delete(parsed.id);
                  resolver(parsed);
                }
              }
            }
            newlineIndex = stdoutBuffer.indexOf("\n");
          }
        }),
      ),
    stderr: () => Sink.drain,
  });

  const { client, layer } = createMcpStdioServerLayer({
    endpoint,
    t3Chat,
    workingFolder,
  });
  const fiber = Effect.runFork(Layer.launch(layer.pipe(Layer.provide(stdioLayer))));

  const sendRaw = async (payload: unknown): Promise<void> => {
    const bytes = encoder.encode(`${JSON.stringify(payload)}\n`);
    await Effect.runPromise(Queue.offer(stdinQueue, bytes));
  };

  return {
    request: async (method, params) => {
      const id = nextId++;
      const promise = new Promise<JsonRpcMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          responses.delete(id);
          reject(new Error(`Timed out waiting for MCP response to ${method}`));
        }, 5_000);
        responses.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
      });
      await sendRaw({
        jsonrpc: "2.0",
        id,
        method,
        ...(params === undefined ? {} : { params }),
      });
      return promise;
    },
    notify: async (method, params) => {
      await sendRaw({
        jsonrpc: "2.0",
        method,
        ...(params === undefined ? {} : { params }),
      });
    },
    close: async () => {
      await Effect.runPromise(Queue.end(stdinQueue));
      await Effect.runPromise(Fiber.interrupt(fiber));
      client.close();
    },
  };
}

export function firstTextBlock(message: JsonRpcMessage): string {
  const blocks = message.result?.["content"] as readonly { readonly text?: string }[] | undefined;
  return blocks?.[0]?.text ?? "";
}

export function callTool(
  mcp: { readonly request: (method: string, params?: unknown) => Promise<JsonRpcMessage> },
  name: string,
  args: Record<string, unknown> = {},
): Promise<JsonRpcMessage> {
  return mcp.request("tools/call", { name, arguments: args });
}
