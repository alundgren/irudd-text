import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface Stop {
  readonly name: string;
  readonly file: string;
  readonly at: string;
  readonly after?: string;
  readonly when?: string;
  readonly watch?: Readonly<Record<string, string>>;
  readonly locals?: boolean;
  readonly most?: number;
}

export interface Follow {
  readonly file: string;
  readonly from: string;
  readonly most?: number;
  readonly watch?: Readonly<Record<string, string>>;
}

export interface RunToRecord {
  readonly script: string;
  readonly args?: readonly string[];
  readonly root: string;
  readonly stops: readonly Stop[];
  readonly follow?: readonly Follow[];
}

export interface RecordedCall {
  readonly name: string;
  readonly file: string;
  readonly line: number;
}

export interface RecordedStep {
  readonly index: number;
  readonly stop: string;
  readonly file: string;
  readonly line: number;
  readonly lineText: string;
  readonly calls: readonly RecordedCall[];
  readonly values: Readonly<Record<string, unknown>>;
}

export interface Recording {
  readonly script: string;
  readonly output: string;
  readonly steps: readonly RecordedStep[];
  readonly neverReached: readonly string[];
}

const SHOW = `globalThis.__show = (value, depth = 5) => {
  const seen = new Set();
  const show = (value, depth) => {
    if (value === undefined) return "undefined";
    if (value === null || typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "string") return value.length > 400 ? value.slice(0, 400) + "…" : value;
    if (typeof value === "function") return "ƒ " + (value.name || "unnamed");
    if (typeof value !== "object") return String(value);
    if (seen.has(value)) return "(again)";
    if (depth === 0) return Array.isArray(value) ? "[…]" : "{…}";
    seen.add(value);
    try {
      if (value instanceof Error) return value.name + ": " + value.message;
      if (value instanceof Map) return Object.fromEntries([...value].slice(0, 20).map(([k, v]) => [String(k), show(v, depth - 1)]));
      if (value instanceof Set) return [...value].slice(0, 20).map((v) => show(v, depth - 1));
      if (Array.isArray(value)) return value.slice(0, 40).map((v) => show(v, depth - 1));
      return Object.fromEntries(Object.entries(value).slice(0, 24).map(([k, v]) => [k, show(v, depth - 1)]));
    } finally {
      seen.delete(value);
    }
  };
  return JSON.stringify(show(value, depth));
}`;

interface CallFrame {
  readonly callFrameId: string;
  readonly functionName: string;
  readonly url: string;
  readonly location: { readonly scriptId: string; readonly lineNumber: number };
  readonly scopeChain: readonly {
    readonly type: string;
    readonly object: { readonly objectId?: string };
  }[];
}

interface Paused {
  readonly callFrames: readonly CallFrame[];
  readonly hitBreakpoints?: readonly string[];
}

class Debugger {
  private readonly socket: WebSocket;
  private nextId = 1;
  private readonly waiting = new Map<
    number,
    { resolve: (result: never) => void; reject: (error: Error) => void }
  >();
  onEvent: (method: string, params: never) => void = () => undefined;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id === undefined) {
        this.onEvent(message.method, message.params as never);
        return;
      }
      const waiter = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (message.error) {
        waiter?.reject(new Error(message.error.message));
      } else {
        waiter?.resolve(message.result as never);
      }
    });
    socket.addEventListener("close", () => {
      for (const { reject } of this.waiting.values()) {
        reject(new Error("The program ended."));
      }
    });
  }

  static async connect(url: string): Promise<Debugger> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("error", () => reject(new Error("No debugger answered.")));
    });
    return new Debugger(socket);
  }

  send<Result>(method: string, params: object = {}): Promise<Result> {
    const id = this.nextId++;
    return new Promise<Result>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject } as never);
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.socket.close();
  }
}

export function lineOf(source: string, at: string, after?: string): number {
  const lines = source.split(/\r?\n/);
  const start = after === undefined ? 0 : lines.findIndex((line) => line.includes(after));
  if (start === -1) {
    throw new Error(`No line has ${after}`);
  }
  const index = lines.findIndex((line, number) => number >= start && line.includes(at));
  if (index === -1) {
    throw new Error(`No line has ${at}${after === undefined ? "" : ` after ${after}`}`);
  }
  return index + 1;
}

export async function recordRun(run: RunToRecord): Promise<Recording> {
  const child = spawn(
    process.execPath,
    ["--inspect-brk=127.0.0.1:0", "--no-warnings", run.script, ...(run.args ?? [])],
    { cwd: run.root, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  const ended = new Promise<void>((resolve) => child.on("exit", () => resolve()));
  const url = await new Promise<string>((resolve, reject) => {
    let said = "";
    child.stderr.on("data", (chunk) => {
      said += chunk;
      const found = /ws:\/\/\S+/.exec(said);
      if (found) {
        resolve(found[0]);
      }
    });
    child.on("exit", () => reject(new Error(`The program ended at once.\n${said}`)));
  });
  let errors = "";
  child.stderr.on("data", (chunk) => (errors += chunk));

  const inspector = await Debugger.connect(url);
  const sources = new Map<string, readonly string[]>();
  const sourceOf = async (file: string): Promise<readonly string[]> => {
    const known = sources.get(file);
    if (known) {
      return known;
    }
    const lines = (await fs.readFile(path.join(run.root, file), "utf8")).split(/\r?\n/);
    sources.set(file, lines);
    return lines;
  };
  const scripts = new Map<string, string>();
  const fileOf = ({ url, location }: CallFrame): string | undefined => {
    const frameUrl = url || (scripts.get(location.scriptId) ?? "");
    if (!frameUrl.startsWith("file:")) {
      return undefined;
    }
    const relative = path.relative(run.root, fileURLToPath(frameUrl));
    return relative.startsWith("..") || relative.includes("node_modules")
      ? undefined
      : relative.replaceAll("\\", "/");
  };

  const steps: RecordedStep[] = [];
  const stopsById = new Map<string, Stop>();
  const followsById = new Map<string, Follow>();
  const taken = new Map<string, number>();
  let following: { readonly follow: Follow; readonly depth: number } | undefined;

  const evaluate = async (frame: CallFrame, expression: string): Promise<unknown> => {
    const { result, exceptionDetails } = await inspector.send<{
      result: { value?: string };
      exceptionDetails?: object;
    }>("Debugger.evaluateOnCallFrame", {
      callFrameId: frame.callFrameId,
      expression: `__show(${expression})`,
      returnByValue: true,
      silent: true,
    });
    return exceptionDetails || result.value === undefined ? undefined : JSON.parse(result.value);
  };

  const localsOf = async (frame: CallFrame): Promise<Record<string, unknown>> => {
    const values: Record<string, unknown> = {};
    for (const scope of frame.scopeChain) {
      if (scope.type !== "local" && scope.type !== "block") {
        continue;
      }
      const { result } = await inspector.send<{ result: readonly { name: string }[] }>(
        "Runtime.getProperties",
        { objectId: scope.object.objectId, ownProperties: true },
      );
      for (const { name } of result) {
        if (!(name in values) && /^[\w$]+$/.test(name) && name !== "this" && name !== "arguments") {
          const value = await evaluate(frame, name);
          if (value !== undefined) {
            values[name] = value;
          }
        }
      }
    }
    return values;
  };

  const take = async (
    paused: Paused,
    name: string,
    watch: Readonly<Record<string, string>>,
    withLocals: boolean,
  ): Promise<void> => {
    const frame = paused.callFrames[0]!;
    const file = fileOf(frame);
    if (file === undefined) {
      return;
    }
    const line = frame.location.lineNumber + 1;
    const values = withLocals ? await localsOf(frame) : {};
    for (const [label, expression] of Object.entries(watch)) {
      const value = await evaluate(frame, expression);
      if (value !== undefined) {
        values[label] = value;
      }
    }
    steps.push({
      index: steps.length,
      stop: name,
      file,
      line,
      lineText: ((await sourceOf(file))[line - 1] ?? "").trim(),
      calls: paused.callFrames.flatMap((call) => {
        const callFile = fileOf(call);
        return callFile === undefined
          ? []
          : [
              {
                name: call.functionName || "(top)",
                file: callFile,
                line: call.location.lineNumber + 1,
              },
            ];
      }),
      values,
    });
    taken.set(name, (taken.get(name) ?? 0) + 1);
  };

  const onPaused = async (paused: Paused): Promise<void> => {
    const ids = paused.hitBreakpoints ?? [];
    if (following) {
      const isInside = paused.callFrames.length >= following.depth;
      const isHere = paused.callFrames.length === following.depth;
      const { follow } = following;
      const name = `follow ${follow.from}`;
      if (isInside && (taken.get(name) ?? 0) < (follow.most ?? 200)) {
        if (isHere) {
          await take(paused, name, follow.watch ?? {}, true);
        }
        await inspector.send(isHere ? "Debugger.stepOver" : "Debugger.stepOut");
        return;
      }
      following = undefined;
    }
    for (const id of ids) {
      const stop = stopsById.get(id);
      const isWanted =
        stop &&
        (taken.get(stop.name) ?? 0) < (stop.most ?? 50) &&
        (stop.when === undefined ||
          (await evaluate(paused.callFrames[0]!, `Boolean(${stop.when})`)));
      if (stop && isWanted) {
        await take(paused, stop.name, stop.watch ?? {}, stop.locals ?? stop.watch === undefined);
      }
      const follow = followsById.get(id);
      if (follow && (taken.get(`follow ${follow.from}`) ?? 0) < (follow.most ?? 200)) {
        following = { follow, depth: paused.callFrames.length };
        await take(paused, `follow ${follow.from}`, follow.watch ?? {}, true);
        await inspector.send("Debugger.stepOver");
        return;
      }
    }
    await inspector.send("Debugger.resume");
  };

  inspector.onEvent = (method, params) => {
    if (method === "Debugger.scriptParsed") {
      const { scriptId, url } = params as { scriptId: string; url: string };
      scripts.set(scriptId, url);
    } else if (method === "Debugger.paused") {
      void onPaused(params as Paused).catch((error: Error) => {
        if (error.message !== "The program ended.") {
          errors += `\n${error.stack}`;
        }
        child.kill();
      });
    } else if (method === "Runtime.executionContextDestroyed") {
      inspector.close();
    }
  };
  await inspector.send("Runtime.enable");
  await inspector.send("Debugger.enable");
  await inspector.send("Runtime.evaluate", { expression: SHOW });
  const breakAt = async (file: string, line: number): Promise<string> => {
    const { breakpointId } = await inspector.send<{ breakpointId: string }>(
      "Debugger.setBreakpointByUrl",
      { url: pathToFileURL(path.join(run.root, file)).href, lineNumber: line - 1 },
    );
    return breakpointId;
  };
  for (const stop of run.stops) {
    const source = (await sourceOf(stop.file)).join("\n");
    stopsById.set(await breakAt(stop.file, lineOf(source, stop.at, stop.after)), stop);
  }
  for (const follow of run.follow ?? []) {
    const source = (await sourceOf(follow.file)).join("\n");
    followsById.set(await breakAt(follow.file, lineOf(source, follow.from) + 1), follow);
  }
  await inspector.send("Runtime.runIfWaitingForDebugger");
  await ended;
  if (child.exitCode !== 0) {
    throw new Error(`The program failed.\n${output}\n${errors}`);
  }
  return {
    script: run.script,
    output,
    steps,
    neverReached: run.stops.map((stop) => stop.name).filter((name) => !taken.has(name)),
  };
}
