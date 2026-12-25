import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const COMPILER_TIMEOUT_MS = 30_000;

export async function packageWindowsLaunchers(
  source: string,
  output: string,
  icon: string,
): Promise<string> {
  const compiler = path.join(
    process.env["SystemRoot"] ?? "C:\\Windows",
    "Microsoft.NET/Framework64/v4.0.30319/csc.exe",
  );
  const exec = promisify(execFile);
  for (const isMcp of [false, true]) {
    await exec(
      compiler,
      [
        "/nologo",
        "/platform:x64",
        isMcp ? "/target:exe" : "/target:winexe",
        ...(isMcp ? ["/define:IRUDD_TEXT_MCP"] : []),
        `/win32icon:${icon}`,
        `/out:${path.join(output, isMcp ? "irudd-text-mcp.exe" : "irudd-text.exe")}`,
        source,
      ],
      { windowsHide: true, timeout: COMPILER_TIMEOUT_MS },
    );
  }
  return icon;
}
