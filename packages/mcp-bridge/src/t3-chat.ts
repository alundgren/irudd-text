import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isT3Chat, type T3Chat } from "@irudd-text/authority";

const WINDOWS_COMMAND = "t3.cmd";
const COMMAND = "t3";

function defaultCommandPath(env: Readonly<Record<string, string | undefined>>): string {
  const t3Home = env["T3CODE_HOME"] ?? path.join(os.homedir(), ".t3");
  return path.join(t3Home, "bin", process.platform === "win32" ? WINDOWS_COMMAND : COMMAND);
}

export function findT3Chat(env: Readonly<Record<string, string | undefined>>): T3Chat | undefined {
  const chat = {
    threadId: env["T3CODE_THREAD_ID"],
    cliPath: env["T3CODE_CLI_PATH"] ?? defaultCommandPath(env),
  };
  return isT3Chat(chat) && fs.existsSync(chat.cliPath) ? chat : undefined;
}
