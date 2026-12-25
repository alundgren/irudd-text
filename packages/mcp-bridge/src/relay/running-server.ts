import { spawn, type ChildProcess } from "node:child_process";
import type { ServerProgram } from "./find-server.ts";
import { onEachLine, readMessage, type Message } from "./messages.ts";

const READY_WITHIN_MS = 15_000;
const GREETING_ID = "irudd-text:greeting";
const TOOLS_ID = "irudd-text:tools";

export class RunningServer {
  readonly program: ServerProgram;
  private readonly child: ChildProcess;
  private onLine: (line: string) => void = () => undefined;
  private onExit: (exitCode: number) => void = () => undefined;

  constructor(program: ServerProgram) {
    this.program = program;
    this.child = spawn(program.command, [program.script], {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    });
    this.child.stdin!.on("error", () => undefined);
    onEachLine(this.child.stdout!, (line) => this.onLine(line));
    this.child.once("error", () => this.onExit(1));
    this.child.once("close", (exitCode) => this.onExit(exitCode ?? 1));
  }

  listen(onLine: (line: string) => void, onExit: (exitCode: number) => void): void {
    this.onLine = onLine;
    this.onExit = onExit;
  }

  send(line: string): void {
    this.child.stdin!.write(`${line}\n`);
  }

  end(): void {
    this.child.stdin!.end();
  }

  stop(): void {
    this.listen(
      () => undefined,
      () => undefined,
    );
    this.child.kill();
  }

  greetAs(greeting: Message): Promise<void> {
    return new Promise((resolve, reject) => {
      const fail = (): void => {
        clearTimeout(timer);
        reject(new Error("The updated irudd-text helper did not start."));
      };
      const timer = setTimeout(fail, READY_WITHIN_MS);
      this.listen((line) => {
        const { id } = readMessage(line);
        if (id === GREETING_ID) {
          this.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
          this.send(JSON.stringify({ jsonrpc: "2.0", id: TOOLS_ID, method: "tools/list" }));
        } else if (id === TOOLS_ID) {
          clearTimeout(timer);
          resolve();
        }
      }, fail);
      this.send(JSON.stringify({ ...greeting, id: GREETING_ID }));
    });
  }
}
