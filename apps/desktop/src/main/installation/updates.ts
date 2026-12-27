import path from "node:path";
import type { UpdateStatus } from "../../ipc.contract.ts";
import {
  activateBuild,
  installationAppDirectory,
  installationBuildDirectory,
  pruneBuilds,
  readInstallation,
  readInstallationLink,
  sameInstallationPath,
  type Installation,
} from "./installation-files.ts";
import { runInstallationCommand, windowsPowerShell } from "./installation-process.ts";
import { AD_HOC_IDENTITY } from "./signing-identity.ts";
import { relaunchTargetForApplication, type RelaunchTarget } from "./relaunch.ts";

const REMOTE_CHECK_TIMEOUT_MS = 30_000;
const BUILD_TIMEOUT_MS = 20 * 60_000;
const MAIN_COMMIT_PATTERN = /^([0-9a-f]{40})\s+refs\/heads\/main$/;

export class AppUpdates {
  private value: UpdateStatus;
  private controller: AbortController | undefined;
  private pending: Promise<void> | undefined;
  private prepared: string | undefined;
  private readonly installation: Installation | undefined;
  private readonly installer: string;
  private readonly onChange: (status: UpdateStatus) => void;

  constructor(
    installation: Installation | undefined,
    installer: string,
    onChange: (status: UpdateStatus) => void,
  ) {
    this.installation = installation;
    this.installer = installer;
    this.onChange = onChange;
    this.value = installation
      ? {
          phase: "idle",
          message: "Updates are checked when irudd-text opens.",
          currentCommit: installation.commit,
        }
      : {
          phase: "unmanaged",
          message: "Automatic updates are available in the installed app.",
        };
  }

  snapshot(): UpdateStatus {
    return { ...this.value };
  }

  check(): Promise<void> {
    if (!this.installation || this.value.phase === "ready") {
      return Promise.resolve();
    }
    if (this.pending) {
      return this.pending;
    }
    const installation = this.installation;
    return this.start((signal) => this.prepareUpdate(installation, signal));
  }

  async activate(): Promise<RelaunchTarget> {
    if (!this.installation || !this.prepared || this.value.phase !== "ready") {
      throw new Error("No update is ready.");
    }
    const application = await activateBuild(this.installation.root, this.prepared);
    return relaunchTargetForApplication(application, this.installation.platform);
  }

  async cancel(): Promise<void> {
    this.controller?.abort();
    await this.pending;
    if (this.value.phase === "ready") {
      this.prepared = undefined;
      this.change({
        phase: "idle",
        message: "Prepared update canceled. irudd-text is still using the current app.",
        nextCommit: undefined,
        output: undefined,
      });
    }
  }

  async prune(): Promise<void> {
    if (this.installation) {
      await pruneBuilds(this.installation);
    }
  }

  private change(next: Partial<UpdateStatus>): void {
    this.value = { ...this.value, ...next };
    this.onChange(this.snapshot());
  }

  private start(prepare: (signal: AbortSignal) => Promise<void>): Promise<void> {
    this.controller = new AbortController();
    const signal = this.controller.signal;
    this.prepared = undefined;
    this.change({
      phase: "checking",
      message: "Checking main for updates…",
      output: undefined,
      nextCommit: undefined,
    });
    this.pending = prepare(signal)
      .catch((error: unknown) => {
        this.change({
          phase: signal.aborted ? "idle" : "error",
          message: signal.aborted
            ? "Build canceled. irudd-text is still using the current app."
            : "Could not prepare the update. irudd-text is still using the current version.",
          output: error instanceof Error ? error.message : "Try again.",
        });
      })
      .finally(() => {
        this.pending = undefined;
        this.controller = undefined;
      });
    return this.pending;
  }

  private async prepareUpdate(installation: Installation, signal: AbortSignal): Promise<void> {
    const source = path.join(installation.root, "source");
    const response = await runInstallationCommand(
      "git",
      ["ls-remote", "origin", "refs/heads/main"],
      {
        cwd: source,
        signal: AbortSignal.any([signal, AbortSignal.timeout(REMOTE_CHECK_TIMEOUT_MS)]),
      },
    );
    const commit = MAIN_COMMIT_PATTERN.exec(response)?.[1];
    if (!commit) {
      throw new Error("Git did not return the main commit. Try checking again.");
    }
    if (commit === installation.commit) {
      this.change({ phase: "idle", message: "irudd-text is up to date." });
      return;
    }
    await this.prepareBuild({ ...installation, commit }, signal);
  }

  private async prepareBuild(installation: Installation, signal: AbortSignal): Promise<void> {
    const { commit } = installation;
    this.change({
      phase: "building",
      message: "Building the update on this computer…",
      nextCommit: commit,
    });
    const isWindows = installation.platform === "win32";
    await runInstallationCommand(
      isWindows ? windowsPowerShell() : "/bin/bash",
      isWindows
        ? [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            this.installer,
            "-Prepare",
            commit,
          ]
        : [this.installer, "--prepare", commit],
      {
        cwd: path.join(installation.root, "source"),
        env: {
          IRUDD_TEXT_INSTALL_ROOT: installation.root,
          IRUDD_TEXT_VP: installation.vp,
          IRUDD_TEXT_SIGNING_IDENTITY: installation.signingIdentity ?? AD_HOC_IDENTITY,
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(BUILD_TIMEOUT_MS)]),
        onOutput: (output) => this.change({ output }),
      },
    );
    const build = await readInstallationLink(installation.root, "prepared");
    if (!build || !sameInstallationPath(build, installationBuildDirectory(installation))) {
      throw new Error("The prepared update has an unexpected location.");
    }
    const metadata = await readInstallation(installationAppDirectory(build, installation.platform));
    if (
      metadata.commit !== commit ||
      metadata.signingIdentity !== installation.signingIdentity ||
      !sameInstallationPath(metadata.root, installation.root) ||
      metadata.platform !== installation.platform
    ) {
      throw new Error("The prepared update has a different commit or installation directory.");
    }
    this.prepared = build;
    this.change({
      phase: "ready",
      message: "Update ready. Restart when you are ready.",
      output: undefined,
    });
  }
}
