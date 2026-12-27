import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const COMPILER_TIMEOUT_MS = 120_000;
const SOURCE = path.join(import.meta.dirname, "mac-default-files.swift");

export async function packageMacDefaultFiles(output: string): Promise<void> {
  await promisify(execFile)(
    "/usr/bin/xcrun",
    ["swiftc", "-O", "-warnings-as-errors", "-o", output, SOURCE],
    { timeout: COMPILER_TIMEOUT_MS },
  );
}
