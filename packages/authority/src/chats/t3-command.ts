import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AuthorityError } from "../authority-error.ts";
import type { T3Chat } from "./t3-chat.ts";

const ANSWERS_WITHIN = "8 seconds";
const T3_VARIABLE = /^T3CODE_/i;
const READ_MESSAGE_FROM_STDIN = "-";

export interface ChatDetails {
  readonly title: string;
  readonly isClosed: boolean;
  readonly isSubagent: boolean;
}

const ThreadShownSchema = Schema.fromJsonString(
  Schema.Struct({
    thread: Schema.Struct({
      title: Schema.String,
      settled: Schema.optional(Schema.Boolean),
      archived: Schema.optional(Schema.Boolean),
      relationshipToParent: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  }),
);

function chatUnreachable(message: string): AuthorityError {
  return new AuthorityError({ code: "chat_unreachable", message });
}

function environmentOutsideAnyChat(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !T3_VARIABLE.test(name)),
  );
}

function startT3(cliPath: string, args: readonly string[]): ChildProcess {
  const options: SpawnOptions = {
    env: environmentOutsideAnyChat(),
    stdio: "pipe",
    windowsHide: true,
  };
  const needsWindowsShell = cliPath.toLowerCase().endsWith(".cmd");
  if (!needsWindowsShell) {
    return spawn(cliPath, args, options);
  }
  return spawn("cmd.exe", ["/d", "/s", "/c", `""${cliPath}" ${args.join(" ")}"`], {
    ...options,
    windowsVerbatimArguments: true,
  });
}

function stopT3(child: ChildProcess): void {
  if (process.platform !== "win32" || child.pid === undefined) {
    child.kill();
    return;
  }
  const systemFolder = path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32");
  spawn(path.join(systemFolder, "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"], {
    stdio: "ignore",
    windowsHide: true,
  }).once("error", () => child.kill());
}

function firstSentence(text: string): string {
  return /^.*?[.!?](?=\s|$)/s.exec(text)?.[0] ?? text;
}

function runT3(
  { cliPath }: T3Chat,
  args: readonly string[],
  input = "",
): Effect.Effect<string, AuthorityError> {
  return Effect.callback<string, AuthorityError>((resume) => {
    const child = startT3(cliPath, args);
    let output = "";
    let problem = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      problem += chunk;
    });
    child.once("error", (error) => resume(Effect.fail(chatUnreachable(error.message))));
    child.once("close", (exitCode) => {
      resume(
        exitCode === 0
          ? Effect.succeed(output)
          : Effect.fail(
              chatUnreachable(firstSentence(problem.trim()) || "T3 Code did not take the message."),
            ),
      );
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
    return Effect.sync(() => {
      stopT3(child);
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: ANSWERS_WITHIN,
      orElse: () => Effect.fail(chatUnreachable("T3 Code did not answer in time.")),
    }),
  );
}

export function sendToChat(chat: T3Chat, message: string): Effect.Effect<void, AuthorityError> {
  return runT3(chat, ["thread", "send", chat.threadId, READ_MESSAGE_FROM_STDIN], message).pipe(
    Effect.asVoid,
  );
}

export function readChatDetails(chat: T3Chat): Effect.Effect<ChatDetails, AuthorityError> {
  return runT3(chat, ["thread", "show", chat.threadId, "--json", "--messages", "1"]).pipe(
    Effect.flatMap((shown) =>
      Schema.decodeUnknownEffect(ThreadShownSchema)(shown).pipe(
        Effect.mapError(() => chatUnreachable("T3 Code described the chat in an unknown way.")),
      ),
    ),
    Effect.map(({ thread }) => ({
      title: thread.title,
      isClosed: Boolean(thread.settled || thread.archived),
      isSubagent: thread.relationshipToParent === "subagent",
    })),
  );
}
