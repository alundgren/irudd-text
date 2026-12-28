import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { DefaultFilesOutcome } from "../ipc.contract.ts";
import { macBundlePathOf } from "./installation/relaunch.ts";

export const MAC_DEFAULT_FILES_TOOL = "irudd-text-default-files";
const FILE_TYPES_THAT_KEEP_THE_DEFAULT_BROWSER = [
  "net.daringfireball.markdown",
  "public.plain-text",
];
const FIRST_MACOS_THAT_ASKS_ABOUT_FILE_TYPES = 27;

export function macAsksAboutFileTypes(macVersion: string): boolean {
  return Number.parseInt(macVersion, 10) >= FIRST_MACOS_THAT_ASKS_ABOUT_FILE_TYPES;
}

export async function chooseMacDefaultFiles(
  appDirectory: string,
  executablePath: string,
): Promise<DefaultFilesOutcome> {
  const bundlePath = macBundlePathOf(executablePath);
  if (!bundlePath) {
    throw new Error("Only an installed irudd-text can open files by default.");
  }
  const tool = path.join(appDirectory, "bin", MAC_DEFAULT_FILES_TOOL);
  const { stdout } = await promisify(execFile)(tool, [
    bundlePath,
    ...FILE_TYPES_THAT_KEEP_THE_DEFAULT_BROWSER,
  ]);
  return stdout.trim() === "nothingLeft" ? "nothingLeft" : "asked";
}
