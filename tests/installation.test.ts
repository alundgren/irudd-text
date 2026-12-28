import { execFile, spawn } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { UpdateStatus } from "../apps/desktop/src/ipc.contract.ts";
import { resolveRuntimeProfile } from "../apps/desktop/src/main/runtime-profile.ts";
import {
  APP_NAME,
  MAC_BUNDLE_NAME,
  MCP_LAUNCHER_NAME,
  activateBuild,
  installationBuildDirectory,
  pointToBuild,
  pruneBuilds,
  readInstallation,
  readInstallationLink,
  validateBuild,
} from "../apps/desktop/src/main/installation/installation-files.ts";
import { findIdentity } from "../apps/desktop/src/main/installation/signing-identity.ts";
import { runInstallationCommand } from "../apps/desktop/src/main/installation/installation-process.ts";
import {
  macBundleExecutablePath,
  relaunchTargetForApplication,
  scheduleMacBundleRelaunch,
} from "../apps/desktop/src/main/installation/relaunch.ts";
import { AppUpdates } from "../apps/desktop/src/main/installation/updates.ts";
import {
  activateWindowsBuild,
  isWindowsLauncher,
} from "../apps/desktop/src/main/installation/windows-installation.ts";

const execFileAsync = promisify(execFile);

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const RELAUNCH_WAIT_TIMEOUT_MS = 5_000;
const RELAUNCH_WAIT_STEP_MS = 25;
const CREATED_DIRS: string[] = [];

async function waitForFileContent(filePath: string): Promise<string> {
  const deadline = Date.now() + RELAUNCH_WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const content = await readFile(filePath, "utf8").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw error;
    });
    if (content !== undefined) {
      return content;
    }
    await new Promise((resolve) => setTimeout(resolve, RELAUNCH_WAIT_STEP_MS));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  CREATED_DIRS.push(dir);
  return dir;
}

async function createFakeMacBuild(root: string, commit: string): Promise<string> {
  const buildDir = path.join(root, "builds", commit);
  const bundle = path.join(buildDir, MAC_BUNDLE_NAME);
  const macosDir = path.join(bundle, "Contents/MacOS");
  const appDir = path.join(bundle, "Contents/Resources/app");
  const binDir = path.join(appDir, "bin");
  await mkdir(macosDir, { recursive: true });
  await mkdir(binDir, { recursive: true });
  const executable = path.join(macosDir, APP_NAME);
  await writeFile(executable, "#!/bin/sh\nexit 0\n");
  await chmod(executable, 0o755);
  const mcpLauncher = path.join(binDir, MCP_LAUNCHER_NAME);
  await writeFile(mcpLauncher, "#!/bin/sh\nexit 0\n");
  await chmod(mcpLauncher, 0o755);
  await writeFile(
    path.join(appDir, "package.json"),
    JSON.stringify({
      name: APP_NAME,
      iruddTextInstallation: { root, vp: "/usr/local/bin/vp", commit },
    }),
  );
  return buildDir;
}

async function createFakeWindowsBuild(root: string, commit: string): Promise<string> {
  const buildDir = path.join(root, "builds", commit);
  const appDir = path.join(buildDir, APP_NAME, "resources/app");
  const binDir = path.join(appDir, "bin");
  await mkdir(binDir, { recursive: true });
  await writeFile(path.join(buildDir, APP_NAME, `${APP_NAME}.exe`), "electron-runtime");
  await writeFile(
    path.join(binDir, `${APP_NAME}.exe`),
    Buffer.from(`${APP_NAME} native desktop launcher v1`),
  );
  await writeFile(
    path.join(binDir, `${MCP_LAUNCHER_NAME}.exe`),
    Buffer.from(`${APP_NAME} native MCP launcher v1`),
  );
  await writeFile(
    path.join(appDir, "package.json"),
    JSON.stringify({
      name: APP_NAME,
      iruddTextInstallation: {
        platform: "win32",
        root,
        vp: "C:\\vp\\vp.exe",
        commit,
      },
    }),
  );
  return buildDir;
}

afterEach(async () => {
  while (CREATED_DIRS.length > 0) {
    const dir = CREATED_DIRS.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("installation files", () => {
  it("validates build directories strictly under root/builds/<40-hex>", () => {
    const root = "/tmp/irudd-text-root";
    expect(() => validateBuild(root, `${root}/builds/${COMMIT_A}`, "darwin")).not.toThrow();
    expect(() => validateBuild(root, `${root}/builds/not-a-commit`, "darwin")).toThrow();
    expect(() => validateBuild(root, `/other/builds/${COMMIT_A}`, "darwin")).toThrow();
  });

  it.skipIf(process.platform === "win32")(
    "activates, updates, links MCP launcher, and prunes old builds on macOS/POSIX",
    async () => {
      const workspace = await makeTempDir("irudd-text-install-test-");
      const root = path.join(workspace, "root");
      const appsDir = path.join(workspace, "Applications");
      const application = path.join(appsDir, MAC_BUNDLE_NAME);
      await mkdir(root, { recursive: true });

      const buildA = await createFakeMacBuild(root, COMMIT_A);
      const buildB = await createFakeMacBuild(root, COMMIT_B);
      const buildC = await createFakeMacBuild(root, COMMIT_C);

      await activateBuild(root, buildA, application);
      expect(await readInstallationLink(root, "current")).toBe(buildA);
      expect(await readInstallationLink(root, "application")).toBe(application);
      expect(await readInstallationLink(root, path.join("bin", MCP_LAUNCHER_NAME))).toBe(
        path.join(
          root,
          "current",
          MAC_BUNDLE_NAME,
          "Contents/Resources/app/bin",
          MCP_LAUNCHER_NAME,
        ),
      );
      const installedMeta = await readInstallation(
        path.join(application, "Contents/Resources/app"),
      );
      expect(installedMeta.commit).toBe(COMMIT_A);

      await activateBuild(root, buildB);
      expect(await readInstallationLink(root, "current")).toBe(buildB);
      expect(await readInstallationLink(root, "previous")).toBe(buildA);
      expect(
        (await readInstallation(path.join(application, "Contents/Resources/app"))).commit,
      ).toBe(COMMIT_B);

      await pointToBuild(root, "prepared", buildC);
      await pruneBuilds({ root, vp: "/usr/local/bin/vp", commit: COMMIT_B });
      await expect(lstat(buildA)).resolves.toBeDefined();
      await expect(lstat(buildB)).resolves.toBeDefined();
      await expect(lstat(buildC)).resolves.toBeDefined();

      const buildOld = await createFakeMacBuild(root, "d".repeat(40));
      await pruneBuilds({ root, vp: "/usr/local/bin/vp", commit: COMMIT_B });
      await expect(lstat(buildOld)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("finds a signing certificate by name or fingerprint and refuses to guess", () => {
    const [first, second] = ["1".repeat(40), "AB".repeat(20)];
    const list = [
      `  1) ${first} "Mine" (CSSMERR_TP_NOT_TRUSTED)`,
      `  2) ${second} "Twice"`,
      `  3) ${"C".repeat(40)} "Twice"`,
      `  1) ${first} "Mine"`,
    ].join("\n");
    expect(findIdentity(list, "Mine")).toBe(first);
    expect(findIdentity(list, second.toLowerCase())).toBe(second);
    expect(() => findIdentity(list, "Twice")).toThrow("fingerprint");
    expect(() => findIdentity(list, "Other")).toThrow("No code signing certificate");
  });

  it("keeps a signed build apart from an unsigned one of the same commit", () => {
    const unsigned = { root: "/r", vp: "/vp", commit: COMMIT_A };
    const signed = installationBuildDirectory({ ...unsigned, signingIdentity: "AB".repeat(20) });
    expect(installationBuildDirectory(unsigned)).toBe(path.join("/r", "builds", COMMIT_A));
    expect(path.basename(signed)).toBe(`${COMMIT_A}-${"AB".repeat(20)}`);
    expect(() => validateBuild("/r", signed)).not.toThrow();
  });

  it.skipIf(process.platform === "win32")(
    "refuses to overwrite an unmanaged application bundle",
    async () => {
      const workspace = await makeTempDir("irudd-text-unmanaged-");
      const root = path.join(workspace, "root");
      const application = path.join(workspace, "Applications", MAC_BUNDLE_NAME);
      await mkdir(application, { recursive: true });
      await writeFile(path.join(application, "README.txt"), "custom app");
      const buildA = await createFakeMacBuild(root, COMMIT_A);

      await expect(activateBuild(root, buildA, application)).rejects.toThrow("not managed");
    },
  );

  it.skipIf(process.platform === "win32")(
    "replaces a legacy managed symlink to current/irudd-text.app",
    async () => {
      const workspace = await makeTempDir("irudd-text-symlink-");
      const root = path.join(workspace, "root");
      const appsDir = path.join(workspace, "Applications");
      const application = path.join(appsDir, MAC_BUNDLE_NAME);
      await mkdir(appsDir, { recursive: true });
      await symlink(path.join(root, "current", MAC_BUNDLE_NAME), application);
      const buildA = await createFakeMacBuild(root, COMMIT_A);

      await activateBuild(root, buildA, application);
      expect((await lstat(application)).isDirectory()).toBe(true);
      expect(await readlink(path.join(root, "current"))).toBe(buildA);
    },
  );

  it("keeps development and test runs isolated from the live installed profile", () => {
    const live = resolveRuntimeProfile({ isPackaged: true, env: {} });
    expect(live.appName).toBe(APP_NAME);
    expect(live.userDataDir).toBeUndefined();
    expect(live.authorityEnv["IRUDD_PROFILE"]).toBeUndefined();

    const dev = resolveRuntimeProfile({ isPackaged: false, env: {} });
    expect(dev.appName).toBe(`${APP_NAME}-dev`);
    expect(dev.userDataDir).toBeUndefined();
    expect(dev.authorityEnv["IRUDD_PROFILE"]).toBe("dev");

    const testState = path.join(os.tmpdir(), "irudd-text-isolated-state");
    const testRun = resolveRuntimeProfile({
      isPackaged: false,
      env: { IRUDD_PROFILE: "test1", IRUDD_STATE_DIR: testState },
    });
    expect(testRun.appName).toBe(`${APP_NAME}-dev`);
    expect(testRun.userDataDir).toBe(path.join(path.resolve(testState), "electron-user-data"));
    expect(testRun.authorityEnv["IRUDD_PROFILE"]).toBe("test1");

    const relative = resolveRuntimeProfile({
      isPackaged: false,
      env: { IRUDD_STATE_DIR: "some-state" },
    });
    expect(relative.authorityEnv["IRUDD_STATE_DIR"]).toBe(path.resolve("some-state"));

    const packagedTest = resolveRuntimeProfile({
      isPackaged: true,
      env: { IRUDD_PROFILE: "pkg1", IRUDD_STATE_DIR: testState },
    });
    expect(packagedTest.appName).toBe(APP_NAME);
    expect(packagedTest.userDataDir).toBe(path.join(path.resolve(testState), "electron-user-data"));
  });

  it("cancels a running installation command and its child processes", async () => {
    const dir = await makeTempDir("irudd-text-cancel-");
    const controller = new AbortController();
    const command = runInstallationCommand(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { cwd: dir, signal: controller.signal },
    );
    controller.abort();
    await expect(command).rejects.toThrow("canceled");
  });

  it("selects macOS bundle or Windows executable relaunch targets", () => {
    expect(relaunchTargetForApplication("/Users/me/Applications/irudd-text.app")).toEqual({
      kind: "macBundle",
      bundlePath: "/Users/me/Applications/irudd-text.app",
    });
    expect(macBundleExecutablePath("/Users/me/Applications/irudd-text.app")).toBe(
      "/Users/me/Applications/irudd-text.app/Contents/MacOS/irudd-text",
    );
    expect(
      relaunchTargetForApplication(
        `C:\\Users\\me\\AppData\\Local\\irudd-text\\builds\\${COMMIT_A}\\irudd-text`,
        "win32",
      ),
    ).toEqual({
      kind: "executable",
      executablePath: `C:\\Users\\me\\AppData\\Local\\irudd-text\\builds\\${COMMIT_A}\\irudd-text\\irudd-text.exe`,
    });
  });

  it.skipIf(process.platform === "win32")(
    "waits for the exiting app before relaunching a macOS bundle through open",
    async () => {
      const dir = await makeTempDir("irudd-text-relaunch-");
      const bundlePath = path.join(dir, "My Apps", MAC_BUNDLE_NAME);
      const recordPath = path.join(dir, "launch.json");
      const fakeOpen = path.join(dir, "fake-open.sh");
      await writeFile(
        fakeOpen,
        [
          "#!/bin/sh",
          `exec "${process.execPath}" -e 'const fs = require("node:fs"); fs.writeFileSync(process.argv[1], JSON.stringify({ argv: process.argv.slice(2), electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null }));' "${recordPath}" "$@"`,
        ].join("\n"),
      );
      await chmod(fakeOpen, 0o755);

      const exitingApp = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      try {
        expect(exitingApp.pid).toBeDefined();
        await scheduleMacBundleRelaunch(bundlePath, {
          parentPid: exitingApp.pid,
          openCommand: fakeOpen,
          pollIntervalMs: 25,
          maxWaitPolls: 200,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        });
        await new Promise((resolve) => setTimeout(resolve, 120));
        await expect(lstat(recordPath)).rejects.toMatchObject({ code: "ENOENT" });

        exitingApp.kill("SIGTERM");
        const recorded = JSON.parse(await waitForFileContent(recordPath)) as {
          readonly argv: readonly string[];
          readonly electronRunAsNode: string | null;
        };
        expect(recorded.argv).toEqual(["-n", "--", bundlePath]);
        expect(recorded.electronRunAsNode).toBeNull();
      } finally {
        if (exitingApp.exitCode === null) {
          exitingApp.kill("SIGKILL");
        }
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "opens late files with the new bundle, and starts it alone when that fails",
    async () => {
      const dir = await makeTempDir("irudd-text-relaunch-files-");
      const bundlePath = path.join(dir, "My Apps", MAC_BUNDLE_NAME);
      const late = path.join(dir, "späte notiz.md");
      const recordPath = path.join(dir, "calls.txt");
      const donePath = path.join(dir, "done.txt");
      const fakeOpen = path.join(dir, "fake-open.sh");
      await writeFile(
        fakeOpen,
        [
          "#!/bin/sh",
          `printf '%s|' "$@" >> "${recordPath}"`,
          `echo >> "${recordPath}"`,
          `[ "$2" = "-a" ] && [ -e "${path.join(dir, "refuse")}" ] && exit 1`,
          `echo done > "${donePath}"`,
        ].join("\n"),
      );
      await chmod(fakeOpen, 0o755);
      const exitedApp = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
      await new Promise((resolve) => exitedApp.once("exit", resolve));
      const relaunch = async (): Promise<readonly string[]> => {
        await rm(donePath, { force: true });
        await rm(recordPath, { force: true });
        await scheduleMacBundleRelaunch(bundlePath, {
          parentPid: exitedApp.pid,
          openCommand: fakeOpen,
          filePaths: [late],
        });
        await waitForFileContent(donePath);
        return (await readFile(recordPath, "utf8")).trim().split("\n");
      };

      const withFile = `-n|-a|${bundlePath}|--|${late}|`;
      expect(await relaunch()).toEqual([withFile]);
      await writeFile(path.join(dir, "refuse"), "");
      expect(await relaunch()).toEqual([withFile, `-n|--|${bundlePath}|`]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "stops waiting if the exiting app never terminates and rejects invalid relaunch inputs",
    async () => {
      await expect(scheduleMacBundleRelaunch("relative/irudd-text.app")).rejects.toThrow(
        "absolute",
      );
      await expect(
        scheduleMacBundleRelaunch("/Applications/irudd-text.app", { parentPid: 0 }),
      ).rejects.toThrow("positive integer");

      const dir = await makeTempDir("irudd-text-relaunch-timeout-");
      const recordPath = path.join(dir, "launch.txt");
      const fakeOpen = path.join(dir, "fake-open.sh");
      await writeFile(fakeOpen, `#!/bin/sh\necho launched > "${recordPath}"\n`);
      await chmod(fakeOpen, 0o755);

      const stuckApp = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      try {
        await scheduleMacBundleRelaunch(path.join(dir, MAC_BUNDLE_NAME), {
          parentPid: stuckApp.pid,
          openCommand: fakeOpen,
          pollIntervalMs: 20,
          maxWaitPolls: 2,
        });
        await new Promise((resolve) => setTimeout(resolve, 150));
        await expect(lstat(recordPath)).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        if (stuckApp.exitCode === null) {
          stuckApp.kill("SIGKILL");
        }
      }
    },
  );

  it.skipIf(process.platform !== "win32")(
    "activates Windows builds, installs desktop and MCP launchers, and rolls back on failure",
    async () => {
      const workspace = await makeTempDir("irudd-text-win-install-");
      const root = path.join(workspace, "root");
      const buildA = await createFakeWindowsBuild(root, COMMIT_A);
      const buildB = await createFakeWindowsBuild(root, COMMIT_B);

      await activateWindowsBuild(root, buildA, () => Promise.resolve());
      expect(await isWindowsLauncher(path.join(root, `${APP_NAME}.exe`), "desktop")).toBe(true);
      expect(
        await isWindowsLauncher(path.join(root, "bin", `${MCP_LAUNCHER_NAME}.exe`), "MCP"),
      ).toBe(true);
      expect(await readInstallationLink(root, "current")).toBe(buildA);

      await expect(
        activateWindowsBuild(root, buildB, () => Promise.reject(new Error("Shortcut failed"))),
      ).rejects.toThrow("Shortcut failed");
      expect(await readInstallationLink(root, "current")).toBe(buildA);
      expect(await readInstallationLink(root, "previous")).toBeUndefined();
    },
  );
});

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "irudd-text test",
      GIT_AUTHOR_EMAIL: "test@irudd-text.local",
      GIT_COMMITTER_NAME: "irudd-text test",
      GIT_COMMITTER_EMAIL: "test@irudd-text.local",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  return stdout.trim();
}

interface TestUpdatesWorkspace {
  readonly workspace: string;
  readonly root: string;
  readonly source: string;
  readonly origin: string;
  readonly application: string;
  readonly installer: string;
  readonly callsFile: string;
  readonly initialCommit: string;
  readonly pushCommit: (label: string) => Promise<string>;
  readonly resetOriginMain: (commit: string) => Promise<void>;
  readonly readPreparedCalls: () => Promise<readonly string[]>;
}

async function createTestUpdatesWorkspace(): Promise<TestUpdatesWorkspace> {
  const workspace = await makeTempDir("irudd-text-updates-");
  const origin = path.join(workspace, "origin.git");
  const author = path.join(workspace, "author");
  const root = path.join(workspace, "root");
  const source = path.join(root, "source");
  const application = path.join(workspace, "Applications", MAC_BUNDLE_NAME);
  const callsFile = path.join(workspace, "prepared-calls.txt");
  const installer = path.join(workspace, "fake-installer.sh");

  await mkdir(origin, { recursive: true });
  await mkdir(author, { recursive: true });
  await mkdir(root, { recursive: true });

  await runGit(origin, ["init", "--bare", "-b", "main"]);
  await runGit(author, ["init", "-b", "main"]);
  await runGit(author, ["remote", "add", "origin", origin]);

  let counter = 0;
  const pushCommit = async (label: string): Promise<string> => {
    counter += 1;
    await writeFile(path.join(author, "version.txt"), `${counter}:${label}\n`);
    await runGit(author, ["add", "version.txt"]);
    await runGit(author, ["commit", "-m", label]);
    await runGit(author, ["push", "origin", "main"]);
    return runGit(author, ["rev-parse", "HEAD"]);
  };

  const resetOriginMain = async (commit: string): Promise<void> => {
    await runGit(origin, ["update-ref", "refs/heads/main", commit]);
  };

  const initialCommit = await pushCommit("initial");
  await runGit(root, ["clone", origin, source]);
  const initialBuild = await createFakeMacBuild(root, initialCommit);
  await activateBuild(root, initialBuild, application);

  await writeFile(
    installer,
    [
      "#!/bin/bash",
      "set -euo pipefail",
      'commit="$2"',
      `printf '%s\\n' "$commit" >> "${callsFile}"`,
      `if [ -f "${path.join(workspace, "fail-commit.txt")}" ] && [ "$(cat "${path.join(workspace, "fail-commit.txt")}")" = "$commit" ]; then`,
      '  echo "simulated build failure for $commit" >&2',
      "  exit 1",
      "fi",
      `if [ -f "${path.join(workspace, "hang-commit.txt")}" ] && [ "$(cat "${path.join(workspace, "hang-commit.txt")}")" = "$commit" ]; then`,
      `  echo started > "${path.join(workspace, "build-started.txt")}"`,
      "  while true; do sleep 1; done",
      "fi",
      `hook="${path.join(workspace, "on-build-hook.sh")}"`,
      'if [ -x "$hook" ]; then',
      '  "$hook" "$commit"',
      "fi",
      'build="$IRUDD_TEXT_INSTALL_ROOT/builds/$commit"',
      `bundle="$build/${MAC_BUNDLE_NAME}"`,
      'mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources/app/bin"',
      `printf '#!/bin/sh\\nexit 0\\n' > "$bundle/Contents/MacOS/${APP_NAME}"`,
      `chmod 755 "$bundle/Contents/MacOS/${APP_NAME}"`,
      `printf '#!/bin/sh\\nexit 0\\n' > "$bundle/Contents/Resources/app/bin/${MCP_LAUNCHER_NAME}"`,
      `chmod 755 "$bundle/Contents/Resources/app/bin/${MCP_LAUNCHER_NAME}"`,
      `cat > "$bundle/Contents/Resources/app/package.json" <<EOF`,
      `{"name":"${APP_NAME}","iruddTextInstallation":{"root":"$IRUDD_TEXT_INSTALL_ROOT","vp":"$IRUDD_TEXT_VP","commit":"$commit"}}`,
      "EOF",
      'ln -sfn "$build" "$IRUDD_TEXT_INSTALL_ROOT/prepared"',
    ].join("\n"),
  );
  await chmod(installer, 0o755);

  const readPreparedCalls = async (): Promise<readonly string[]> => {
    const text = await readFile(callsFile, "utf8").catch(() => "");
    return text.trim() ? text.trim().split("\n") : [];
  };

  return {
    workspace,
    root,
    source,
    origin,
    application,
    installer,
    callsFile,
    initialCommit,
    pushCommit,
    resetOriginMain,
    readPreparedCalls,
  };
}

describe.skipIf(process.platform === "win32")("AppUpdates pre-restart refresh", () => {
  it("activates the already-prepared update immediately when no newer commit exists", async () => {
    const env = await createTestUpdatesWorkspace();
    const commitB = await env.pushCommit("update-b");
    const statuses: UpdateStatus[] = [];
    const updates = new AppUpdates(
      { root: env.root, vp: "/usr/local/bin/vp", commit: env.initialCommit },
      env.installer,
      (status) => statuses.push(status),
    );

    await updates.check();
    expect(updates.snapshot().phase).toBe("ready");
    expect(await env.readPreparedCalls()).toEqual([commitB]);

    const relaunchTarget = await updates.activate();
    expect(relaunchTarget).toEqual({ kind: "macBundle", bundlePath: env.application });
    expect(await env.readPreparedCalls()).toEqual([commitB]);
    expect(
      (await readInstallation(path.join(env.application, "Contents/Resources/app"))).commit,
    ).toBe(commitB);
    expect(statuses.some((status) => status.phase === "checking" && status.restarting)).toBe(true);
  });

  it("checks for newer updates on restart, builds the newer commit first, and activates it", async () => {
    const env = await createTestUpdatesWorkspace();
    const commitB = await env.pushCommit("update-b");
    const statuses: UpdateStatus[] = [];
    const updates = new AppUpdates(
      { root: env.root, vp: "/usr/local/bin/vp", commit: env.initialCommit },
      env.installer,
      (status) => statuses.push(status),
    );

    await updates.check();
    expect(updates.snapshot().phase).toBe("ready");

    const commitC = await env.pushCommit("update-c");
    const relaunchTarget = await updates.activate();

    expect(relaunchTarget).toEqual({ kind: "macBundle", bundlePath: env.application });
    expect(await env.readPreparedCalls()).toEqual([commitB, commitC]);
    expect(
      (await readInstallation(path.join(env.application, "Contents/Resources/app"))).commit,
    ).toBe(commitC);
    expect(
      statuses.some(
        (status) =>
          status.phase === "building" && status.restarting && status.nextCommit === commitC,
      ),
    ).toBe(true);
  });

  it("stops re-checking once the spawn timestamp budget expires so continuous commits cannot loop forever", async () => {
    const env = await createTestUpdatesWorkspace();
    const commitB = await env.pushCommit("update-b");
    let now = 1_000_000;
    const updates = new AppUpdates(
      { root: env.root, vp: "/usr/local/bin/vp", commit: env.initialCommit },
      env.installer,
      (status) => {
        if (status.phase === "building" && status.restarting) {
          now += 60_000;
        }
      },
      { now: () => now, restartRefreshBudgetMs: 60_000 },
    );

    await updates.check();
    const commitC = await env.pushCommit("update-c");
    const commitD = await env.pushCommit("update-d");
    await env.resetOriginMain(commitC);

    const hook = path.join(env.workspace, "on-build-hook.sh");
    await writeFile(
      hook,
      [
        "#!/bin/bash",
        "set -euo pipefail",
        `if [ "$1" = "${commitC}" ]; then`,
        `  git -C "${env.origin}" update-ref refs/heads/main "${commitD}"`,
        "fi",
      ].join("\n"),
    );
    await chmod(hook, 0o755);

    const relaunchTarget = await updates.activate();
    expect(relaunchTarget).toEqual({ kind: "macBundle", bundlePath: env.application });
    expect(await env.readPreparedCalls()).toEqual([commitB, commitC]);
    expect(
      (await readInstallation(path.join(env.application, "Contents/Resources/app"))).commit,
    ).toBe(commitC);
  });

  it("caps consecutive rebuilds during restart even if the clock does not advance", async () => {
    const env = await createTestUpdatesWorkspace();
    const commitB = await env.pushCommit("update-b");
    const updates = new AppUpdates(
      { root: env.root, vp: "/usr/local/bin/vp", commit: env.initialCommit },
      env.installer,
      () => undefined,
      { now: () => 1_000_000, restartRefreshBudgetMs: 600_000, maxRestartRefreshBuilds: 2 },
    );

    await updates.check();
    const commitC = await env.pushCommit("update-c");
    const commitD = await env.pushCommit("update-d");
    const commitE = await env.pushCommit("update-e");
    await env.resetOriginMain(commitC);

    const hook = path.join(env.workspace, "on-build-hook.sh");
    await writeFile(
      hook,
      [
        "#!/bin/bash",
        "set -euo pipefail",
        `if [ "$1" = "${commitC}" ]; then`,
        `  git -C "${env.origin}" update-ref refs/heads/main "${commitD}"`,
        `elif [ "$1" = "${commitD}" ]; then`,
        `  git -C "${env.origin}" update-ref refs/heads/main "${commitE}"`,
        "fi",
      ].join("\n"),
    );
    await chmod(hook, 0o755);

    const relaunchTarget = await updates.activate();
    expect(relaunchTarget).toEqual({ kind: "macBundle", bundlePath: env.application });
    expect(await env.readPreparedCalls()).toEqual([commitB, commitC, commitD]);
    expect(
      (await readInstallation(path.join(env.application, "Contents/Resources/app"))).commit,
    ).toBe(commitD);
  });

  it("falls back to activating the already-prepared update when the remote check fails", async () => {
    const env = await createTestUpdatesWorkspace();
    const commitB = await env.pushCommit("update-b");
    const updates = new AppUpdates(
      { root: env.root, vp: "/usr/local/bin/vp", commit: env.initialCommit },
      env.installer,
      () => undefined,
    );

    await updates.check();
    await rm(env.origin, { recursive: true, force: true });

    const relaunchTarget = await updates.activate();
    expect(relaunchTarget).toEqual({ kind: "macBundle", bundlePath: env.application });
    expect(
      (await readInstallation(path.join(env.application, "Contents/Resources/app"))).commit,
    ).toBe(commitB);
  });

  it("aborts cleanly without restarting when canceled while building a newer update", async () => {
    const env = await createTestUpdatesWorkspace();
    await env.pushCommit("update-b");
    const updates = new AppUpdates(
      { root: env.root, vp: "/usr/local/bin/vp", commit: env.initialCommit },
      env.installer,
      () => undefined,
    );

    await updates.check();
    const commitC = await env.pushCommit("update-c");
    await writeFile(path.join(env.workspace, "hang-commit.txt"), commitC);

    const activating = updates.activate();
    await waitForFileContent(path.join(env.workspace, "build-started.txt"));
    await updates.cancel();

    expect(await activating).toBeUndefined();
    expect(updates.snapshot()).toMatchObject({
      phase: "idle",
      restarting: undefined,
    });
    expect(
      (await readInstallation(path.join(env.application, "Contents/Resources/app"))).commit,
    ).toBe(env.initialCommit);
  });

  it("reports an error without restarting when building a newer update fails", async () => {
    const env = await createTestUpdatesWorkspace();
    await env.pushCommit("update-b");
    const updates = new AppUpdates(
      { root: env.root, vp: "/usr/local/bin/vp", commit: env.initialCommit },
      env.installer,
      () => undefined,
    );

    await updates.check();
    const commitC = await env.pushCommit("update-c");
    await writeFile(path.join(env.workspace, "fail-commit.txt"), commitC);

    expect(await updates.activate()).toBeUndefined();
    expect(updates.snapshot()).toMatchObject({
      phase: "error",
      restarting: undefined,
      restartFailed: true,
    });
    expect(updates.snapshot().output).toContain(`simulated build failure for ${commitC}`);
    expect(
      (await readInstallation(path.join(env.application, "Contents/Resources/app"))).commit,
    ).toBe(env.initialCommit);
  });

  it("marks up to date without restarting if main was reverted to the running commit", async () => {
    const env = await createTestUpdatesWorkspace();
    await env.pushCommit("update-b");
    const updates = new AppUpdates(
      { root: env.root, vp: "/usr/local/bin/vp", commit: env.initialCommit },
      env.installer,
      () => undefined,
    );

    await updates.check();
    await env.resetOriginMain(env.initialCommit);

    expect(await updates.activate()).toBeUndefined();
    expect(updates.snapshot()).toMatchObject({
      phase: "idle",
      restarting: undefined,
      message: "irudd-text is up to date.",
    });
    expect(
      (await readInstallation(path.join(env.application, "Contents/Resources/app"))).commit,
    ).toBe(env.initialCommit);
  });

  it("deduplicates concurrent activate calls into one refresh and activation", async () => {
    const env = await createTestUpdatesWorkspace();
    const commitB = await env.pushCommit("update-b");
    const updates = new AppUpdates(
      { root: env.root, vp: "/usr/local/bin/vp", commit: env.initialCommit },
      env.installer,
      () => undefined,
    );

    await updates.check();
    const commitC = await env.pushCommit("update-c");

    const [first, second] = await Promise.all([updates.activate(), updates.activate()]);
    expect(first).toEqual({ kind: "macBundle", bundlePath: env.application });
    expect(second).toEqual(first);
    expect(await env.readPreparedCalls()).toEqual([commitB, commitC]);
    expect(
      (await readInstallation(path.join(env.application, "Contents/Resources/app"))).commit,
    ).toBe(commitC);
  });
});
