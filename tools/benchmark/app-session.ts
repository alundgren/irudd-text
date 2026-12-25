import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  _electron as electron,
  type CDPSession,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { AuthorityIpcClient, resolveLocalIpcEndpoint } from "../../packages/authority/src/index.ts";
import { FRAME_BUDGET_MS } from "./types.contract.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const DESKTOP_MAIN_ENTRY = path.join(REPO_ROOT, "apps/desktop/dist/main/main.mjs");
const ELECTRON_NODE_MODE_ENV = "ELECTRON_RUN_AS_NODE";
const READY_SELECTOR = "[data-ready]";
const DEFAULT_TIMEOUT_MS = 20_000;
const CONDITION_POLL_MS = 25;

export const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

export interface LaunchBenchmarkAppOptions {
  readonly stateDir?: string | undefined;
  readonly profile?: string | undefined;
  readonly openFilePath?: string | undefined;
  readonly openFolderPath?: string | undefined;
  readonly waitForFirstLine?: boolean | undefined;
  readonly keepStateDir?: boolean | undefined;
}

export interface BenchmarkAppSession {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly client: AuthorityIpcClient;
  readonly rootPid: number;
  readonly stateDir: string;
  readonly profile: string;
  readonly launchToReadyMs: number;
  readonly launchToPaintMs: number;
  readonly waitForNextPaint: () => Promise<void>;
  readonly collectV8HeapMib: () => Promise<number>;
  readonly close: () => Promise<void>;
}

function cleanEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && name !== ELECTRON_NODE_MODE_ENV && name !== "IRUDD_HEADLESS_TEST") {
      environment[name] = value;
    }
  }
  return environment;
}

export async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, CONDITION_POLL_MS));
  }
  throw new Error(`Benchmark timed out after ${timeoutMs} ms.`);
}

export function waitForPaint(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => resolve();
          channel.port2.postMessage(undefined);
        });
      }),
  );
}

export async function launchBenchmarkApp(
  options: LaunchBenchmarkAppOptions = {},
): Promise<BenchmarkAppSession> {
  const ownedStateDir = options.stateDir === undefined;
  const stateDir =
    options.stateDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), "irudd-bench-state-")));
  const profile = options.profile ?? `bench${crypto.randomBytes(4).toString("hex")}`;
  const endpoint = resolveLocalIpcEndpoint({ profile, stateDir });

  const startedAt = performance.now();
  const app = await electron.launch({
    args: [DESKTOP_MAIN_ENTRY],
    cwd: REPO_ROOT,
    env: {
      ...cleanEnvironment(),
      IRUDD_PROFILE: endpoint.profile,
      IRUDD_STATE_DIR: endpoint.stateDir,
      ...(options.openFolderPath === undefined
        ? {}
        : { IRUDD_OPEN_FOLDER: options.openFolderPath }),
      ...(options.openFilePath === undefined ? {} : { IRUDD_OPEN_FILE: options.openFilePath }),
    },
  });

  const childProcess = app.process();
  const rootPid = childProcess.pid;
  if (rootPid === undefined) {
    await app.close();
    throw new Error("Launched Electron process has no PID.");
  }

  try {
    app.context().setDefaultTimeout(DEFAULT_TIMEOUT_MS);
    const page = await app.firstWindow();
    await page.waitForSelector(READY_SELECTOR, { timeout: DEFAULT_TIMEOUT_MS });
    if (options.waitForFirstLine) {
      await waitForCondition(async () => {
        const count = await page.locator(".irudd-editor-line-text").count();
        if (count === 0) {
          return false;
        }
        const firstText = await page.locator(".irudd-editor-line-text").first().textContent();
        return firstText !== null && firstText.length > 0;
      });
    }
    const launchToReadyMs = performance.now() - startedAt;
    await waitForPaint(page);
    const launchToPaintMs = performance.now() - startedAt;

    const cdp = await page.context().newCDPSession(page);
    const client = new AuthorityIpcClient({
      endpoint,
      clientName: "benchmark-runner",
      role: "agent",
    });

    return {
      app,
      page,
      cdp,
      client,
      rootPid,
      stateDir,
      profile: endpoint.profile,
      launchToReadyMs,
      launchToPaintMs,
      waitForNextPaint: () => waitForPaint(page),
      collectV8HeapMib: async () => {
        await cdp.send("HeapProfiler.enable");
        await cdp.send("HeapProfiler.collectGarbage");
        const usage = await cdp.send("Runtime.getHeapUsage");
        return usage.usedSize / (1024 * 1024);
      },
      close: async () => {
        client.close();
        await app.close();
        if (ownedStateDir && !options.keepStateDir) {
          await fs.rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
        }
      },
    };
  } catch (error) {
    await app.close().catch(() => undefined);
    if (ownedStateDir && !options.keepStateDir) {
      await fs.rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
    }
    throw error;
  }
}

export async function startFrameRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as unknown as {
      __benchFrameState?: {
        running: boolean;
        lastTime: number | undefined;
        deltas: number[];
        rafId: number;
      };
    };
    const state = {
      running: true,
      lastTime: undefined as number | undefined,
      deltas: [] as number[],
      rafId: 0,
    };
    const tick = (now: number): void => {
      if (!state.running) {
        return;
      }
      if (state.lastTime !== undefined) {
        state.deltas.push(now - state.lastTime);
      }
      state.lastTime = now;
      state.rafId = requestAnimationFrame(tick);
    };
    win.__benchFrameState = state;
    state.rafId = requestAnimationFrame(tick);
  });
}

export async function stopFrameRecorder(page: Page): Promise<readonly number[]> {
  const deltas = await page.evaluate(() => {
    const win = window as unknown as {
      __benchFrameState?: {
        running: boolean;
        deltas: number[];
        rafId: number;
      };
    };
    const state = win.__benchFrameState;
    if (!state) {
      return [] as number[];
    }
    state.running = false;
    cancelAnimationFrame(state.rafId);
    const recorded = state.deltas.slice();
    win.__benchFrameState = undefined;
    return recorded;
  });
  return deltas.map((delta) => Math.max(0, delta - FRAME_BUDGET_MS));
}

export async function measureFrameLateness(
  page: Page,
  action: () => Promise<void>,
): Promise<readonly number[]> {
  await startFrameRecorder(page);
  await action();
  await waitForPaint(page);
  const lateness = await stopFrameRecorder(page);
  if (lateness.length === 0) {
    throw new Error("Frame recorder captured zero frames.");
  }
  return lateness;
}

export async function installKeystrokeProbe(
  page: Page,
  options: { readonly trackMarkdownPreview?: boolean | undefined } = {},
): Promise<void> {
  await page.evaluate((trackPreview) => {
    const win = window as unknown as {
      __benchKeyProbe?: {
        keyLatencies: number[];
        previewLatencies: number[];
        pendingPreviewStarts: number[];
        cleanup: () => void;
      };
    };
    win.__benchKeyProbe?.cleanup();
    const keyLatencies: number[] = [];
    const previewLatencies: number[] = [];
    const pendingPreviewStarts: number[] = [];

    const onKeyDown = (): void => {
      const start = performance.now();
      if (trackPreview) {
        pendingPreviewStarts.push(start);
      }
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          keyLatencies.push(performance.now() - start);
        };
        channel.port2.postMessage(undefined);
      });
    };

    window.addEventListener("keydown", onKeyDown, true);

    let observer: MutationObserver | undefined;
    if (trackPreview) {
      const article = document.querySelector(".page-text");
      if (article) {
        observer = new MutationObserver(() => {
          const starts = pendingPreviewStarts.splice(0);
          if (starts.length === 0) {
            return;
          }
          requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
              const done = performance.now();
              for (const start of starts) {
                previewLatencies.push(done - start);
              }
            };
            channel.port2.postMessage(undefined);
          });
        });
        observer.observe(article, { childList: true, subtree: true, characterData: true });
      }
    }

    win.__benchKeyProbe = {
      keyLatencies,
      previewLatencies,
      pendingPreviewStarts,
      cleanup: () => {
        window.removeEventListener("keydown", onKeyDown, true);
        observer?.disconnect();
      },
    };
  }, options.trackMarkdownPreview ?? false);
}

export async function collectKeystrokeProbe(page: Page): Promise<{
  readonly keyLatencies: readonly number[];
  readonly previewLatencies: readonly number[];
}> {
  await waitForPaint(page);
  return page.evaluate(() => {
    const win = window as unknown as {
      __benchKeyProbe?: {
        keyLatencies: number[];
        previewLatencies: number[];
        cleanup: () => void;
      };
    };
    const probe = win.__benchKeyProbe;
    if (!probe) {
      return { keyLatencies: [] as number[], previewLatencies: [] as number[] };
    }
    const result = {
      keyLatencies: probe.keyLatencies.slice(),
      previewLatencies: probe.previewLatencies.slice(),
    };
    probe.cleanup();
    win.__benchKeyProbe = undefined;
    return result;
  });
}

export async function typeBurst(
  page: Page,
  count: number,
  options: { readonly intervalMs?: number | undefined } = {},
): Promise<void> {
  const intervalMs = options.intervalMs ?? 20;
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789 ";
  for (let index = 0; index < count; index++) {
    const char = alphabet[index % alphabet.length]!;
    await page.keyboard.press(char === " " ? "Space" : char);
    if (intervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
}
