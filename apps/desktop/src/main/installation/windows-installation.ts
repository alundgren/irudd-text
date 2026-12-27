import { constants } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path, { win32 } from "node:path";
import {
  APP_NAME,
  MCP_LAUNCHER_NAME,
  installationAppDirectory,
  installationBuildDirectory,
  pointToInstallationPath,
  readInstallation,
  readInstallationLink,
  sameInstallationPath,
  validateBuild,
} from "./installation-files.ts";
import { runInstallationCommand, windowsPowerShell } from "./installation-process.ts";

export const WINDOWS_APP_ID = "alundgren.irudd-text";
export const WINDOWS_DEFAULT_FILES_URL = "ms-settings:defaultapps?registeredAppUser=irudd-text";

const INTEGRATION_TIMEOUT_MS = 60_000;
const RUNNING_BUILDS_TIMEOUT_MS = 15_000;

export async function isWindowsLauncher(
  filePath: string,
  kind: "desktop" | "MCP",
): Promise<boolean> {
  return readFile(filePath).then(
    (bytes) => bytes.includes(Buffer.from(`${APP_NAME} native ${kind} launcher v1`)),
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      return false;
    },
  );
}

export async function integrateWindows(root: string, build: string): Promise<void> {
  const backup = await mkdtemp(path.join(root, ".integration-"));
  let shouldCleanup = true;
  const run = (action: "apply" | "restore"): Promise<string> =>
    runInstallationCommand(
      windowsPowerShell(),
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join(installationAppDirectory(build, "win32"), "windows-integration.ps1"),
        "-Root",
        root,
        "-Backup",
        backup,
        "-Action",
        action,
      ],
      { cwd: root, signal: AbortSignal.timeout(INTEGRATION_TIMEOUT_MS) },
    );
  try {
    const warning = await run("apply");
    if (warning) {
      process.stderr.write(`${warning}\n`);
    }
  } catch (error) {
    try {
      await run("restore");
    } catch (restoreError) {
      shouldCleanup = false;
      throw new AggregateError(
        [error, restoreError],
        `Could not restore irudd-text's Windows integration. Backups remain at ${backup}.`,
      );
    }
    throw error;
  } finally {
    if (shouldCleanup) {
      await rm(backup, { recursive: true, force: true }).catch(() => {
        process.stderr.write("Could not remove the temporary Windows registration backup.\n");
      });
    }
  }
}

async function ensureLauncherInstalled(
  sourcePath: string,
  destinationPath: string,
  kind: "desktop" | "MCP",
): Promise<boolean> {
  await mkdir(path.dirname(destinationPath), { recursive: true });
  try {
    await copyFile(sourcePath, destinationPath, constants.COPYFILE_EXCL);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
    if (!(await isWindowsLauncher(destinationPath, kind))) {
      throw new Error(
        `${destinationPath} already exists and is not irudd-text's launcher. Move it aside and retry.`,
      );
    }
    return false;
  }
}

async function rollbackWindowsActivation(
  root: string,
  changedLinks: readonly [string, string | undefined][],
  installedLaunchers: readonly string[],
  originalError: unknown,
): Promise<never> {
  const restoreErrors: unknown[] = [];
  for (const [name, before] of [...changedLinks].reverse()) {
    try {
      await pointToInstallationPath(root, name, before, "win32");
    } catch (restoreError) {
      restoreErrors.push(restoreError);
    }
  }
  for (const launcher of installedLaunchers) {
    try {
      await rm(launcher, { force: true });
    } catch (restoreError) {
      restoreErrors.push(restoreError);
    }
  }
  if (restoreErrors.length > 0) {
    throw new AggregateError(
      [originalError, ...restoreErrors],
      "Could not restore every irudd-text installation reference. Run install.ps1 to repair the installation.",
    );
  }
  throw originalError;
}

export async function activateWindowsBuild(
  root: string,
  build: string,
  integrate: (installRoot: string, buildDir: string) => Promise<void> = integrateWindows,
): Promise<string> {
  validateBuild(root, build);
  const appDirectory = installationAppDirectory(build, "win32");
  await access(path.join(build, APP_NAME, `${APP_NAME}.exe`));
  const metadata = await readInstallation(appDirectory);
  if (
    metadata.platform !== "win32" ||
    !sameInstallationPath(metadata.root, root) ||
    !sameInstallationPath(installationBuildDirectory(metadata), build)
  ) {
    throw new Error(
      "The prepared Windows update has a different commit or installation directory.",
    );
  }
  const lock = path.join(root, ".activation-lock");
  await mkdir(lock).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(
        "Another irudd-text activation may be running. Wait for it to finish and retry.",
      );
    }
    throw error;
  });

  const changedLinks: [string, string | undefined][] = [];
  const installedLaunchers: string[] = [];
  try {
    const current = await readInstallationLink(root, "current");
    const previous = await readInstallationLink(root, "previous");
    const desktopLauncher = path.join(root, `${APP_NAME}.exe`);
    if (
      await ensureLauncherInstalled(
        path.join(appDirectory, "bin", `${APP_NAME}.exe`),
        desktopLauncher,
        "desktop",
      )
    ) {
      installedLaunchers.push(desktopLauncher);
    }
    const mcpLauncher = path.join(root, "bin", `${MCP_LAUNCHER_NAME}.exe`);
    if (
      await ensureLauncherInstalled(
        path.join(appDirectory, "bin", `${MCP_LAUNCHER_NAME}.exe`),
        mcpLauncher,
        "MCP",
      )
    ) {
      installedLaunchers.push(mcpLauncher);
    }

    const links: [string, string | undefined, string][] = [];
    if (current && current !== build) {
      links.push(["previous", previous, current]);
    }
    links.push(["current", current, build]);
    for (const [name, before, after] of links) {
      await pointToInstallationPath(root, name, after, "win32");
      changedLinks.push([name, before]);
    }
    await integrate(root, build);
    return path.join(build, APP_NAME);
  } catch (error) {
    return rollbackWindowsActivation(root, changedLinks, installedLaunchers, error);
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

export async function runningWindowsBuilds(root: string): Promise<string[]> {
  const output = await runInstallationCommand(
    windowsPowerShell(),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ConvertTo-Json -Compress -InputObject @((Get-CimInstance Win32_Process -Filter "Name = '${APP_NAME}.exe'").ExecutablePath | Where-Object { $_ })`,
    ],
    { cwd: root, signal: AbortSignal.timeout(RUNNING_BUILDS_TIMEOUT_MS) },
  );
  const paths: unknown = JSON.parse(output);
  if (
    !Array.isArray(paths) ||
    !paths.every((value): value is string => typeof value === "string")
  ) {
    throw new Error("Could not read running irudd-text applications.");
  }
  return paths
    .map((executablePath) => win32.dirname(win32.dirname(executablePath)))
    .filter((build) => {
      try {
        validateBuild(root, build, "win32");
        return true;
      } catch {
        return false;
      }
    })
    .map((build) => win32.join(root, "builds", win32.basename(build)));
}
