import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import path, { win32 } from "node:path";
import { promisify } from "node:util";
import * as Schema from "effect/Schema";
import { activateWindowsBuild, runningWindowsBuilds } from "./windows-installation.ts";

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const BUILD_NAME_PATTERN = /^[0-9a-f]{40}$/;
const SPOTLIGHT_TIMEOUT_MS = 10_000;

const InstallationSchema = Schema.Struct({
  platform: Schema.optionalKey(Schema.Literal("win32")),
  root: Schema.String,
  vp: Schema.String,
  commit: Schema.String.check(Schema.isPattern(COMMIT_PATTERN)),
});

export type Installation = typeof InstallationSchema.Type;

export const APP_NAME = "irudd-text";
export const MAC_BUNDLE_NAME = `${APP_NAME}.app`;
export const MCP_LAUNCHER_NAME = `${APP_NAME}-mcp`;

function isMissingError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function logWarning(message: string): void {
  process.stderr.write(`${message}\n`);
}

function installationPathKey(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === "win32"
    ? win32.toNamespacedPath(win32.resolve(filePath)).toLowerCase()
    : filePath;
}

export function sameInstallationPath(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return installationPathKey(left, platform) === installationPathKey(right, platform);
}

export function installationBuildDirectory(installation: Installation): string {
  return path.join(installation.root, "builds", installation.commit);
}

export function installationAppDirectory(build: string, platform?: "win32"): string {
  return path.join(
    build,
    platform === "win32"
      ? `${APP_NAME}/resources/app`
      : `${MAC_BUNDLE_NAME}/Contents/Resources/app`,
  );
}

export function installedMcpLauncherPath(installation: Installation): string {
  const pathOps = installation.platform === "win32" ? win32 : path.posix;
  return pathOps.join(
    installation.root,
    "bin",
    installation.platform === "win32" ? `${MCP_LAUNCHER_NAME}.exe` : MCP_LAUNCHER_NAME,
  );
}

export async function readInstallation(appDirectory: string): Promise<Installation> {
  const manifest = JSON.parse(await readFile(path.join(appDirectory, "package.json"), "utf8")) as {
    readonly iruddTextInstallation?: unknown;
  };
  const installation = Schema.decodeUnknownSync(InstallationSchema)(manifest.iruddTextInstallation);
  if (!path.isAbsolute(installation.root) || !path.isAbsolute(installation.vp)) {
    throw new Error("irudd-text installation paths are invalid. Run the installer again.");
  }
  return installation;
}

export function validateBuild(
  root: string,
  build: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const pathOps = platform === "win32" ? win32 : path.posix;
  if (
    !sameInstallationPath(pathOps.dirname(build), pathOps.join(root, "builds"), platform) ||
    !BUILD_NAME_PATTERN.test(pathOps.basename(build))
  ) {
    throw new Error("The prepared app is outside irudd-text's build directory.");
  }
}

export async function readInstallationLink(
  root: string,
  name: string,
): Promise<string | undefined> {
  const target = path.join(root, name);
  const existing = await lstat(target).catch((error: unknown) => {
    if (!isMissingError(error)) {
      throw error;
    }
    return undefined;
  });
  if (existing && !existing.isSymbolicLink()) {
    throw new Error(`${target} is not an irudd-text installation link. Move it aside and retry.`);
  }
  if (!existing) {
    return undefined;
  }
  const linked = await readlink(target);
  if (linked.startsWith("\\\\?\\UNC\\")) {
    return `\\\\${linked.slice(8)}`;
  }
  return linked.startsWith("\\\\?\\") ? linked.slice(4) : linked;
}

export async function pointToInstallationPath(
  root: string,
  name: string,
  targetPath: string | undefined,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const existing = await readInstallationLink(root, name);
  const linkPath = path.join(root, name);
  if (targetPath === undefined) {
    await rm(linkPath, { force: true });
    return;
  }
  await mkdir(path.dirname(linkPath), { recursive: true });
  const temporary = path.join(
    path.dirname(linkPath),
    `.${path.basename(linkPath)}-${randomUUID()}`,
  );
  const backup = `${temporary}.previous`;
  let moved = false;
  try {
    await symlink(targetPath, temporary, platform === "win32" ? "junction" : undefined);
    if (platform === "win32" && existing !== undefined) {
      await rename(linkPath, backup);
      moved = true;
    }
    try {
      await rename(temporary, linkPath);
    } catch (error) {
      if (moved) {
        await rename(backup, linkPath);
      }
      throw error;
    }
    await rm(backup, { force: true }).catch(() => {
      logWarning("Could not remove an old irudd-text installation reference.");
    });
  } finally {
    await rm(temporary, { force: true }).catch(() => {
      logWarning("Could not remove a temporary irudd-text installation reference.");
    });
  }
}

export async function pointToBuild(
  root: string,
  name: "current" | "previous" | "prepared",
  build: string,
): Promise<void> {
  validateBuild(root, build);
  await pointToInstallationPath(root, name, build);
}

async function acquireActivationLock(root: string): Promise<string> {
  const lock = path.join(root, ".activation-lock");
  await mkdir(lock).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(
        "Another irudd-text activation may be running. Wait for it to finish and retry.",
      );
    }
    throw error;
  });
  return lock;
}

async function isManagedMacApplication(root: string, application: string): Promise<boolean> {
  const existing = await lstat(application).catch((error: unknown) => {
    if (!isMissingError(error)) {
      throw error;
    }
    return undefined;
  });
  if (!existing) {
    return true;
  }
  if (existing.isSymbolicLink()) {
    return (await readlink(application)) === path.join(root, "current", MAC_BUNDLE_NAME);
  }
  if (!existing.isDirectory()) {
    return false;
  }
  return readInstallation(path.join(application, "Contents/Resources/app")).then(
    (value) => value.root === root,
    () => false,
  );
}

async function resolveMacApplicationPath(root: string, requested?: string): Promise<string> {
  const recorded = await readInstallationLink(root, "application");
  const application =
    requested ?? recorded ?? path.join(homedir(), "Applications", MAC_BUNDLE_NAME);
  if (!path.isAbsolute(application)) {
    throw new Error("irudd-text's application path must be absolute.");
  }
  await mkdir(path.dirname(application), { recursive: true });
  const parent = await realpath(path.dirname(application));
  const installationRoot = await realpath(root);
  if (parent === installationRoot || parent.startsWith(`${installationRoot}${path.sep}`)) {
    throw new Error("Install irudd-text.app outside its build and installation directories.");
  }
  if (!(await isManagedMacApplication(root, application))) {
    throw new Error(
      `${application} already exists and is not managed by this installer. Move it aside and retry.`,
    );
  }
  return application;
}

async function swapMacBundleAndLinks(options: {
  readonly root: string;
  readonly build: string;
  readonly application: string;
  readonly replacement: string;
  readonly backup: string;
}): Promise<void> {
  const { root, build, application, replacement, backup } = options;
  const current = await readInstallationLink(root, "current");
  const previous = await readInstallationLink(root, "previous");
  const recordedApplication = await readInstallationLink(root, "application");
  const recordedMcpLink = await readInstallationLink(root, path.join("bin", MCP_LAUNCHER_NAME));
  const hasExistingApp = await lstat(application).then(
    () => true,
    (error: unknown) => {
      if (!isMissingError(error)) {
        throw error;
      }
      return false;
    },
  );

  const changedLinks: [string, string | undefined][] = [];
  let moved = false;
  let installed = false;
  try {
    if (hasExistingApp) {
      await rename(application, backup);
      moved = true;
    }
    await rename(replacement, application);
    installed = true;

    const mcpTarget = path.join(
      root,
      "current",
      MAC_BUNDLE_NAME,
      "Contents/Resources/app/bin",
      MCP_LAUNCHER_NAME,
    );
    const links: [string, string | undefined, string][] = [
      ["current", current, build],
      ["application", recordedApplication, application],
      [path.join("bin", MCP_LAUNCHER_NAME), recordedMcpLink, mcpTarget],
    ];
    if (current && current !== build) {
      links.unshift(["previous", previous, current]);
    }
    for (const [name, before, after] of links) {
      await pointToInstallationPath(root, name, after);
      changedLinks.push([name, before]);
    }
  } catch (error) {
    try {
      for (const [name, before] of changedLinks.reverse()) {
        await pointToInstallationPath(root, name, before);
      }
      if (installed) {
        await rm(application, { recursive: true, force: true });
      }
      if (moved) {
        await rename(backup, application);
      }
    } catch (restoreError) {
      throw new AggregateError(
        [error, restoreError],
        `Could not restore irudd-text. Its previous app is at ${backup}.`,
      );
    }
    throw error;
  }
}

export async function activateBuild(
  root: string,
  build: string,
  requestedApplication?: string,
): Promise<string> {
  if (process.platform === "win32") {
    return activateWindowsBuild(root, build);
  }
  validateBuild(root, build);
  const bundle = path.join(build, MAC_BUNDLE_NAME);
  await access(path.join(bundle, "Contents/MacOS", APP_NAME), constants.X_OK);
  const metadata = await readInstallation(path.join(bundle, "Contents/Resources/app"));
  if (metadata.root !== root || installationBuildDirectory(metadata) !== build) {
    throw new Error("The prepared update has a different commit or installation directory.");
  }

  const lock = await acquireActivationLock(root);
  let staging: string | undefined;
  let shouldCleanup = true;
  try {
    const application = await resolveMacApplicationPath(root, requestedApplication);
    const parent = await realpath(path.dirname(application));
    staging = await mkdtemp(path.join(parent, ".irudd-text-install-"));
    const replacement = path.join(staging, MAC_BUNDLE_NAME);
    const backup = path.join(staging, "previous.app");
    await cp(bundle, replacement, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    shouldCleanup = false;
    try {
      await swapMacBundleAndLinks({ root, build, application, replacement, backup });
      shouldCleanup = true;
    } catch (error) {
      shouldCleanup = !(error instanceof AggregateError);
      throw error;
    }
    if (process.platform === "darwin") {
      await promisify(execFile)("/usr/bin/mdimport", [application], {
        timeout: SPOTLIGHT_TIMEOUT_MS,
      }).catch(() => {
        logWarning("irudd-text was installed, but Spotlight could not refresh its index yet.");
      });
    }
    return application;
  } finally {
    try {
      if (staging && shouldCleanup) {
        await rm(staging, { recursive: true, force: true }).catch(() => {
          logWarning(`Could not remove the temporary installation directory ${staging}.`);
        });
      }
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }
}

async function hasActiveInstallationLock(root: string): Promise<boolean> {
  for (const name of [".install-lock", ".activation-lock"]) {
    const exists = await access(path.join(root, name)).then(
      () => true,
      () => false,
    );
    if (exists) {
      return true;
    }
  }
  return false;
}

export async function pruneBuilds(installation: Installation): Promise<void> {
  if (await hasActiveInstallationLock(installation.root)) {
    return;
  }
  const running =
    installation.platform === "win32" && process.platform === "win32"
      ? await runningWindowsBuilds(installation.root).catch(() => undefined)
      : [];
  if (!running) {
    return;
  }
  const keep = new Set(
    [installationBuildDirectory(installation), ...running].map((filePath) =>
      installationPathKey(filePath),
    ),
  );
  for (const name of ["current", "previous", "prepared"]) {
    const target = await readInstallationLink(installation.root, name).catch(() => undefined);
    if (target) {
      keep.add(installationPathKey(path.resolve(installation.root, target)));
    }
  }
  const builds = path.join(installation.root, "builds");
  const entries = await readdir(builds, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const directory = path.join(builds, entry.name);
    if (
      entry.isDirectory() &&
      BUILD_NAME_PATTERN.test(entry.name) &&
      !keep.has(installationPathKey(directory))
    ) {
      await rm(directory, { recursive: true });
    }
  }
}
