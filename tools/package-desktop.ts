import { execFile } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { packager } from "@electron/packager";
import {
  APP_NAME,
  MAC_BUNDLE_NAME,
  MCP_LAUNCHER_NAME,
} from "../apps/desktop/src/main/installation/installation-files.ts";
import { AD_HOC_IDENTITY } from "../apps/desktop/src/main/installation/signing-identity.ts";
import { MAC_DEFAULT_FILES_TOOL } from "../apps/desktop/src/main/mac-default-files.ts";
import { MAC_INFO } from "./mac-info.ts";
import { packageMacDefaultFiles } from "./package-mac-default-files.ts";
import { packageWindowsLaunchers } from "./package-windows-launcher.ts";

const SMOKE_TIMEOUT_MS = 30_000;
const EXECUTABLE_MODE = 0o755;
const APP_BUNDLE_ID = "alundgren.irudd-text";
const SIGNING_IDENTITY = process.env["IRUDD_TEXT_SIGNING_IDENTITY"] || AD_HOC_IDENTITY;
const SIGNER = SIGNING_IDENTITY === AD_HOC_IDENTITY ? {} : { signingIdentity: SIGNING_IDENTITY };
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DESKTOP_ROOT = path.join(REPO_ROOT, "apps/desktop");
const require = createRequire(import.meta.url);
const exec = promisify(execFile);

async function resolveGitCommit(): Promise<string> {
  const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT });
  return stdout.trim();
}

async function copyAppArtifacts(stageSource: string, isWindows: boolean): Promise<void> {
  await mkdir(path.join(stageSource, "dist"), { recursive: true });
  for (const entry of ["main", "preload", "renderer", "daemon", "mcp"]) {
    await cp(path.join(DESKTOP_ROOT, "dist", entry), path.join(stageSource, "dist", entry), {
      recursive: true,
    });
  }
  await cp(path.join(DESKTOP_ROOT, "icons"), path.join(stageSource, "icons"), {
    recursive: true,
  });
  for (const notice of ["LICENSE", "THIRD-PARTY-ICONS.txt"]) {
    await cp(path.join(REPO_ROOT, notice), path.join(stageSource, notice));
  }
  const installer = isWindows ? "install.ps1" : "install.sh";
  await cp(path.join(REPO_ROOT, installer), path.join(stageSource, installer));
  if (!isWindows) {
    await chmod(path.join(stageSource, installer), EXECUTABLE_MODE);
  }
}

async function prepareLaunchers(
  stageSource: string,
  isWindows: boolean,
): Promise<string | undefined> {
  const binDir = path.join(stageSource, "bin");
  await mkdir(binDir, { recursive: true });
  if (isWindows) {
    const iconPath = await packageWindowsLaunchers(
      path.join(REPO_ROOT, "tools/windows-launcher.cs"),
      binDir,
      path.join(DESKTOP_ROOT, "icons/icon.ico"),
    );
    await cp(
      path.join(REPO_ROOT, "tools/windows-integration.ps1"),
      path.join(stageSource, "windows-integration.ps1"),
    );
    return iconPath;
  }
  const macLauncher = path.join(binDir, MCP_LAUNCHER_NAME);
  await cp(path.join(REPO_ROOT, "tools/irudd-text-mcp.sh"), macLauncher);
  await chmod(macLauncher, EXECUTABLE_MODE);
  await packageMacDefaultFiles(path.join(binDir, MAC_DEFAULT_FILES_TOOL));
  return undefined;
}

async function smokeCheckPackagedRuntime(bundle: string, isWindows: boolean): Promise<void> {
  const resources = isWindows
    ? path.join(bundle, "resources/app")
    : path.join(bundle, "Contents/Resources/app");
  const executable = isWindows
    ? path.join(bundle, `${APP_NAME}.exe`)
    : path.join(bundle, "Contents/MacOS", APP_NAME);
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };

  await exec(executable, ["-e", 'new (require("node:sqlite").DatabaseSync)(":memory:").close()'], {
    cwd: resources,
    env,
    windowsHide: true,
    timeout: SMOKE_TIMEOUT_MS,
  });
  await exec(executable, ["--check", path.join(resources, "dist/daemon/authority-daemon.mjs")], {
    cwd: resources,
    env,
    windowsHide: true,
    timeout: SMOKE_TIMEOUT_MS,
  });
  for (const script of ["mcp-shim.mjs", "mcp-server.mjs"]) {
    await exec(executable, ["--check", path.join(resources, "dist/mcp", script)], {
      cwd: resources,
      env,
      windowsHide: true,
      timeout: SMOKE_TIMEOUT_MS,
    });
  }
}

async function moveIntoOutput(
  bundle: string,
  outputDir: string,
  isWindows: boolean,
): Promise<string> {
  await mkdir(path.resolve(outputDir), { recursive: true });
  const destination = path.resolve(outputDir, isWindows ? APP_NAME : MAC_BUNDLE_NAME);
  await rename(bundle, destination).catch(async (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
      throw error;
    }
    await cp(bundle, destination, { recursive: true, verbatimSymlinks: true });
  });
  return destination;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const outputDir = args[0] === "--" ? args[1] : args[0];
  if (!outputDir) {
    throw new Error("Expected an output directory argument.");
  }
  const installRoot = process.env["IRUDD_TEXT_INSTALL_ROOT"];
  const vp = process.env["IRUDD_TEXT_VP"];
  if (!installRoot || !path.isAbsolute(installRoot) || !vp || !path.isAbsolute(vp)) {
    throw new Error("IRUDD_TEXT_INSTALL_ROOT and IRUDD_TEXT_VP must be absolute paths.");
  }

  const isWindows = process.platform === "win32";
  if (!isWindows && process.platform !== "darwin") {
    throw new Error("Desktop packaging supports macOS and Windows 11 x64.");
  }

  const manifest = JSON.parse(await readFile(path.join(DESKTOP_ROOT, "package.json"), "utf8")) as {
    readonly version: string;
  };
  const commit = await resolveGitCommit();
  const electronManifest = require("electron/package.json") as { readonly version: string };
  const temporary = await mkdtemp(path.join(tmpdir(), "irudd-text-package-"));

  try {
    const stageSource = path.join(temporary, "source");
    await mkdir(stageSource, { recursive: true });
    await writeFile(
      path.join(stageSource, "package.json"),
      JSON.stringify({
        name: APP_NAME,
        productName: APP_NAME,
        version: manifest.version,
        type: "module",
        main: "dist/main/main.mjs",
        iruddTextInstallation: {
          root: path.resolve(installRoot),
          vp,
          commit,
          ...(isWindows ? { platform: "win32" } : {}),
          ...SIGNER,
        },
      }),
    );
    await copyAppArtifacts(stageSource, isWindows);
    const windowsIcon = await prepareLaunchers(stageSource, isWindows);

    const isolatedPackagerTmpdir = path.join(temporary, "packager");
    const [directory] = await packager({
      dir: stageSource,
      out: path.join(temporary, "output"),
      tmpdir: isolatedPackagerTmpdir,
      name: APP_NAME,
      appBundleId: APP_BUNDLE_ID,
      appCategoryType: "public.app-category.developer-tools",
      icon: windowsIcon,
      extraResource: isWindows ? [] : [path.join(DESKTOP_ROOT, "icons/icon.icns")],
      extendInfo: MAC_INFO,
      platform: isWindows ? "win32" : "darwin",
      arch: process.arch as "arm64" | "x64",
      electronVersion: electronManifest.version,
      prune: false,
      asar: false,
      osxSign: isWindows
        ? undefined
        : {
            identity: SIGNING_IDENTITY,
            identityValidation: false,
            continueOnError: false,
            optionsForFile: () => ({ hardenedRuntime: false, timestamp: "none" }),
          },
    });

    if (!directory) {
      throw new Error("@electron/packager did not produce an output bundle.");
    }
    const bundle = isWindows ? directory : path.join(directory, MAC_BUNDLE_NAME);
    await smokeCheckPackagedRuntime(bundle, isWindows);
    const packaged = await moveIntoOutput(bundle, outputDir, isWindows);
    process.stdout.write(`Packaged ${APP_NAME} at ${packaged}\n`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

await main();
