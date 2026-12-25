import type { Readable, Writable } from "node:stream";
import type { ServerFinder } from "./find-server.ts";
import { onEachLine, readMessage, type Message } from "./messages.ts";
import { RunningServer } from "./running-server.ts";

const LOOK_FOR_UPDATE_EVERY_MS = 3_000;
const RETRY_UPDATE_AFTER_MS = 60_000;
const TOOLS_CHANGED = JSON.stringify({
  jsonrpc: "2.0",
  method: "notifications/tools/list_changed",
});

export interface ServerRelayOptions extends ServerFinder {
  readonly input: Readable;
  readonly output: Writable;
  readonly onEnd: (exitCode: number) => void;
}

export class ServerRelay {
  private readonly options: ServerRelayOptions;
  private readonly unanswered = new Set<string | number>();
  private current: RunningServer;
  private next: { readonly server: RunningServer; isReady: boolean } | undefined;
  private held: { readonly line: string; readonly message: Message }[] = [];
  private greeting: Message | undefined;
  private isGreeted = false;
  private updateNotBeforeMs = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(options: ServerRelayOptions) {
    this.options = options;
    this.current = new RunningServer(options.findServer() ?? options.ownServer);
  }

  start(): void {
    this.follow(this.current);
    onEachLine(this.options.input, (line) => this.fromAgent(line));
    this.options.input.once("end", () => this.end());
    this.timer = setInterval(() => this.lookForUpdate(), LOOK_FOR_UPDATE_EVERY_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.next?.server.stop();
    this.current.stop();
  }

  private end(): void {
    clearInterval(this.timer);
    this.giveUpUpdate();
    this.current.end();
  }

  private follow(server: RunningServer): void {
    server.listen(
      (line) => this.fromServer(line),
      (exitCode) => {
        this.stop();
        this.options.onEnd(exitCode);
      },
    );
  }

  private fromAgent(line: string): void {
    const message = readMessage(line);
    if (message.method === "initialize") {
      this.greeting = message;
    }
    const isRequest = message.method !== undefined && message.id !== undefined;
    if (isRequest) {
      this.lookForUpdate();
    }
    if (this.next && (isRequest || this.cancelsHeld(message))) {
      this.held.push({ line, message });
      return;
    }
    this.pass(line, message);
  }

  private cancelsHeld({ method, params }: Message): boolean {
    return (
      method === "notifications/cancelled" &&
      this.held.some(({ message }) => message.id !== undefined && message.id === params?.requestId)
    );
  }

  private pass(line: string, { id, method, params }: Message): void {
    if (method !== undefined && id !== undefined) {
      this.unanswered.add(id);
    }
    this.current.send(line);
    if (method === "notifications/initialized") {
      this.isGreeted = true;
    }
    if (method === "notifications/cancelled" && params?.requestId !== undefined) {
      this.unanswered.delete(params.requestId);
      this.switchWhenQuiet();
    }
  }

  private fromServer(line: string): void {
    this.toAgent(line);
    const { id, method } = readMessage(line);
    if (id !== undefined && method === undefined) {
      this.unanswered.delete(id);
      this.switchWhenQuiet();
    }
  }

  private toAgent(line: string): void {
    this.options.output.write(`${line}\n`);
  }

  private lookForUpdate(): void {
    if (!this.greeting || !this.isGreeted || this.next || Date.now() < this.updateNotBeforeMs) {
      return;
    }
    const program = this.options.findServer();
    if (!program || program.script === this.current.program.script) {
      return;
    }
    const next = { server: new RunningServer(program), isReady: false };
    this.next = next;
    next.server.greetAs(this.greeting).then(
      () => {
        next.isReady = true;
        this.switchWhenQuiet();
      },
      () => {
        if (this.next === next) {
          this.updateNotBeforeMs = Date.now() + RETRY_UPDATE_AFTER_MS;
          this.giveUpUpdate();
        }
      },
    );
  }

  private switchWhenQuiet(): void {
    if (!this.next?.isReady || this.unanswered.size > 0) {
      return;
    }
    const before = this.current;
    this.current = this.next.server;
    this.next = undefined;
    before.stop();
    this.follow(this.current);
    this.toAgent(TOOLS_CHANGED);
    this.passHeld();
  }

  private giveUpUpdate(): void {
    this.next?.server.stop();
    this.next = undefined;
    this.passHeld();
  }

  private passHeld(): void {
    const { held } = this;
    this.held = [];
    held.forEach(({ line, message }) => this.pass(line, message));
  }
}
