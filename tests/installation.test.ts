import { chmod, lstat, mkdir, mkdtemp, readlink, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { describeAgentSetup } from "../apps/desktop/src/main/agent-setup.ts";
import { resolveRuntimeProfile } from "../apps/desktop/src/main/runtime-profile.ts";
import {
  APP_NAME,
  MAC_BUNDLE_NAME,
  MCP_LAUNCHER_NAME,
  activateBuild,
  installedMcpLauncherPath,
  pointToBuild,
  pruneBuilds,
  readInstallation,
  readInstallationLink,
  validateBuild,
  type Installation,
} from "../apps/desktop/src/main/installation/installation-files.ts";
import { runInstallationCommand } from "../apps/desktop/src/main/installation/installation-process.ts";
import {
  activateWindowsBuild,
  isWindowsLauncher,
} from "../apps/desktop/src/main/installation/windows-installation.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const CREATED_DIRS: string[] = [];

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

  it("formats MCP setup for installed launchers, standalone bundles, and dev checkouts", () => {
    const installed = describeAgentSetup({
      launcherPath: "/Users/me/.local/share/irudd-text/bin/irudd-text-mcp",
      env: {},
    });
    expect(installed.claudeCommand).toBe(
      'claude mcp add irudd-text --scope user -- "/Users/me/.local/share/irudd-text/bin/irudd-text-mcp"',
    );
    expect(installed.codexCommand).toBe(
      'codex mcp add irudd-text -- "/Users/me/.local/share/irudd-text/bin/irudd-text-mcp"',
    );
    expect(JSON.parse(installed.otherClients)).toEqual({
      mcpServers: {
        "irudd-text": {
          command: "/Users/me/.local/share/irudd-text/bin/irudd-text-mcp",
        },
      },
    });

    const dev = describeAgentSetup({
      shimPath: "/repo/packages/mcp-bridge/src/bin/mcp-shim.ts",
      env: { IRUDD_PROFILE: "work" },
    });
    expect(dev.claudeCommand).toBe(
      'claude mcp add irudd-text --scope user -e "IRUDD_PROFILE=work" -- node "/repo/packages/mcp-bridge/src/bin/mcp-shim.ts"',
    );
    expect(JSON.parse(dev.otherClients)).toEqual({
      mcpServers: {
        "irudd-text": {
          command: "node",
          args: ["/repo/packages/mcp-bridge/src/bin/mcp-shim.ts"],
          env: { IRUDD_PROFILE: "work" },
        },
      },
    });
  });

  it("computes platform-appropriate MCP launcher paths", () => {
    const mac: Installation = { root: "/opt/irudd-text", vp: "/bin/vp", commit: COMMIT_A };
    const win: Installation = {
      platform: "win32",
      root: "C:\\Users\\me\\AppData\\Local\\irudd-text",
      vp: "C:\\vp\\vp.exe",
      commit: COMMIT_A,
    };
    expect(installedMcpLauncherPath(mac)).toBe("/opt/irudd-text/bin/irudd-text-mcp");
    expect(installedMcpLauncherPath(win)).toBe(
      "C:\\Users\\me\\AppData\\Local\\irudd-text\\bin\\irudd-text-mcp.exe",
    );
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
