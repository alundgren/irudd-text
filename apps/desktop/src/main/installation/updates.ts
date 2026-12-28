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
const RESTART_REMOTE_CHECK_TIMEOUT_MS = 10_000;
const RESTART_REFRESH_BUDGET_MS = 5 * 60_000;
const MAX_RESTART_REFRESH_BUILDS = 3;
const BUILD_TIMEOUT_MS = 20 * 60_000;
const MAIN_COMMIT_PATTERN = /^([0-9a-f]{40})\s+refs\/heads\/main$/;

export interface AppUpdatesOptions {
  readonly now?: (() => number) | undefined;
  readonly restartRefreshBudgetMs?: number | undefined;
  readonly maxRestartRefreshBuilds?: number | undefined;
  readonly restartRemoteCheckTimeoutMs?: number | undefined;
}

export class AppUpdates {
  private value: UpdateStatus;
  private controller: AbortController | undefined;
  private pending: Promise<void> | undefined;
  private activating: Promise<RelaunchTarget | undefined> | undefined;
  private prepared: string | undefined;
  private preparedCommit: string | undefined;
  private readonly installation: Installation | undefined;
  private readonly installer: string;
  private readonly onChange: (status: UpdateStatus) => void;
  private readonly now: () => number;
  private readonly restartRefreshBudgetMs: number;
  private readonly maxRestartRefreshBuilds: number;
  private readonly restartRemoteCheckTimeoutMs: number;

  constructor(
    installation: Installation | undefined,
    installer: string,
    onChange: (status: UpdateStatus) => void,
    options: AppUpdatesOptions = {},
  ) {
    this.installation = installation;
    this.installer = installer;
    this.onChange = onChange;
    this.now = options.now ?? Date.now;
    this.restartRefreshBudgetMs = options.restartRefreshBudgetMs ?? RESTART_REFRESH_BUDGET_MS;
    this.maxRestartRefreshBuilds = options.maxRestartRefreshBuilds ?? MAX_RESTART_REFRESH_BUILDS;
    this.restartRemoteCheckTimeoutMs =
      options.restartRemoteCheckTimeoutMs ?? RESTART_REMOTE_CHECK_TIMEOUT_MS;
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

  activate(): Promise<RelaunchTarget | undefined> {
    if (this.activating) {
      return this.activating;
    }
    if (
      !this.installation ||
      !this.prepared ||
      !this.preparedCommit ||
      this.value.phase !== "ready"
    ) {
      return Promise.reject(new Error("No update is ready."));
    }
    const installation = this.installation;
    const controller = new AbortController();
    this.controller = controller;
    const run = this.runActivate(installation, controller.signal);
    const finished = run.finally(() => {
      if (this.activating === finished) {
        this.activating = undefined;
      }
      if (this.controller === controller) {
        this.controller = undefined;
        this.pending = undefined;
      }
    });
    this.activating = finished;
    this.pending = finished.then(
      () => undefined,
      () => undefined,
    );
    return finished;
  }

  async cancel(): Promise<void> {
    this.controller?.abort();
    await this.pending;
    if (this.value.phase === "ready") {
      this.prepared = undefined;
      this.preparedCommit = undefined;
      this.change({
        phase: "idle",
        restarting: undefined,
        restartFailed: undefined,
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
    this.preparedCommit = undefined;
    this.change({
      phase: "checking",
      restarting: undefined,
      restartFailed: undefined,
      message: "Checking main for updates…",
      output: undefined,
      nextCommit: undefined,
    });
    this.pending = prepare(signal)
      .catch((error: unknown) => {
        this.change({
          phase: signal.aborted ? "idle" : "error",
          restarting: undefined,
          restartFailed: undefined,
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

  private async runActivate(
    installation: Installation,
    signal: AbortSignal,
  ): Promise<RelaunchTarget | undefined> {
    const readyToActivate = await this.refreshBeforeRestart(installation, signal);
    if (!readyToActivate || signal.aborted || !this.prepared) {
      return undefined;
    }
    return this.activatePrepared(installation, this.prepared, signal);
  }

  private async refreshBeforeRestart(
    installation: Installation,
    signal: AbortSignal,
  ): Promise<boolean> {
    const startedAt = this.now();
    let builds = 0;

    try {
      while (true) {
        this.change({
          phase: "checking",
          restarting: true,
          restartFailed: undefined,
          message: "Checking for newer updates before restarting…",
          output: undefined,
        });
        const commit = await this.readRemoteMainCommitForRestart(installation, signal);
        if (!commit || commit === this.preparedCommit) {
          return true;
        }
        if (commit === installation.commit) {
          this.clearPrepared({ phase: "idle", message: "irudd-text is up to date." });
          return false;
        }
        await this.prepareBuild({ ...installation, commit }, signal, { restarting: true });
        builds += 1;
        if (
          builds >= this.maxRestartRefreshBuilds ||
          this.now() - startedAt >= this.restartRefreshBudgetMs
        ) {
          return true;
        }
      }
    } catch (error: unknown) {
      const wasBuilding = builds > 0 || this.value.phase === "building";
      this.clearPrepared(
        signal.aborted
          ? {
              phase: "idle",
              message: wasBuilding
                ? "Build canceled. irudd-text is still using the current app."
                : "Update canceled. irudd-text is still using the current app.",
            }
          : {
              phase: "error",
              restartFailed: true,
              message:
                "Could not prepare the newer update. irudd-text is still using the current version.",
              output: error instanceof Error ? error.message : "Try again.",
            },
      );
      return false;
    }
  }

  private async readRemoteMainCommitForRestart(
    installation: Installation,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    try {
      const commit = await this.readRemoteMainCommit(
        installation,
        signal,
        this.restartRemoteCheckTimeoutMs,
      );
      signal.throwIfAborted();
      return commit;
    } catch (error: unknown) {
      if (signal.aborted) {
        throw error;
      }
      return undefined;
    }
  }

  private clearPrepared(
    next: Pick<UpdateStatus, "phase" | "message" | "output" | "restartFailed">,
  ): void {
    this.prepared = undefined;
    this.preparedCommit = undefined;
    this.change({
      phase: next.phase,
      restarting: undefined,
      restartFailed: next.restartFailed,
      message: next.message,
      nextCommit: undefined,
      output: next.output,
    });
  }

  private async activatePrepared(
    installation: Installation,
    preparedBuild: string,
    signal: AbortSignal,
  ): Promise<RelaunchTarget | undefined> {
    this.change({
      phase: "ready",
      restarting: true,
      message: "Restarting to finish the update…",
      nextCommit: this.preparedCommit,
      output: undefined,
    });

    try {
      const application = await activateBuild(installation.root, preparedBuild);
      if (signal.aborted) {
        return undefined;
      }
      return relaunchTargetForApplication(application, installation.platform);
    } catch (error: unknown) {
      if (signal.aborted) {
        return undefined;
      }
      this.change({
        phase: "ready",
        restarting: undefined,
        message: "Update ready. Restart when you are ready.",
        nextCommit: this.preparedCommit,
        output: undefined,
      });
      throw error;
    }
  }

  private async readRemoteMainCommit(
    installation: Installation,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<string> {
    const source = path.join(installation.root, "source");
    const response = await runInstallationCommand(
      "git",
      ["ls-remote", "origin", "refs/heads/main"],
      {
        cwd: source,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      },
    );
    const commit = MAIN_COMMIT_PATTERN.exec(response)?.[1];
    if (!commit) {
      throw new Error("Git did not return the main commit. Try checking again.");
    }
    return commit;
  }

  private async prepareUpdate(installation: Installation, signal: AbortSignal): Promise<void> {
    const commit = await this.readRemoteMainCommit(installation, signal, REMOTE_CHECK_TIMEOUT_MS);
    if (commit === installation.commit) {
      this.change({ phase: "idle", message: "irudd-text is up to date." });
      return;
    }
    await this.prepareBuild({ ...installation, commit }, signal, { restarting: false });
  }

  private async prepareBuild(
    installation: Installation,
    signal: AbortSignal,
    options: { readonly restarting: boolean },
  ): Promise<void> {
    const { commit } = installation;
    this.change({
      phase: "building",
      restarting: options.restarting || undefined,
      message: options.restarting
        ? "Building a newer update before restarting…"
        : "Building the update on this computer…",
      nextCommit: commit,
      output: undefined,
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
    this.preparedCommit = commit;
    if (!options.restarting) {
      this.change({
        phase: "ready",
        restarting: undefined,
        message: "Update ready. Restart when you are ready.",
        output: undefined,
      });
    }
  }
}
