import path from "node:path";
import * as Schema from "effect/Schema";

const LONGEST_THREAD_ID = 500;
const THREAD_ID = /^[A-Za-z0-9](?:[A-Za-z0-9:._-]|%[0-9A-Fa-f]{2})*$/;
const COMMAND_NAMES: ReadonlySet<string> = new Set(["t3", "t3.cmd", "t3.exe"]);
const UNSAFE_IN_WINDOWS_COMMAND = /["%\r\n]/;

function isT3Command(cliPath: string): boolean {
  return (
    path.isAbsolute(cliPath) &&
    COMMAND_NAMES.has(path.basename(cliPath).toLowerCase()) &&
    !UNSAFE_IN_WINDOWS_COMMAND.test(cliPath)
  );
}

export const T3ChatSchema = Schema.Struct({
  threadId: Schema.String.check(Schema.isMaxLength(LONGEST_THREAD_ID), Schema.isPattern(THREAD_ID)),
  cliPath: Schema.String.check(
    Schema.makeFilter(isT3Command, { message: "Expected the full path of the t3 command" }),
  ),
});

export type T3Chat = typeof T3ChatSchema.Type;

export const isT3Chat = Schema.is(T3ChatSchema);
