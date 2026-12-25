import type { Readable } from "node:stream";

export interface Message {
  readonly id?: string | number;
  readonly method?: string;
  readonly params?: { readonly requestId?: string | number };
}

export function readMessage(line: string): Message {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

export function onEachLine(stream: Readable, handle: (line: string) => void): void {
  let unfinished: string[] = [];
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    const [first = "", ...others] = chunk.split("\n");
    unfinished.push(first);
    for (const next of others) {
      const line = unfinished.join("");
      unfinished = [next];
      if (line.trim().length > 0) {
        handle(line);
      }
    }
  });
}
