import path from "node:path";
import { _electron as electron, type ElectronApplication } from "@playwright/test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DESKTOP_MAIN_ENTRY = path.join(REPO_ROOT, "apps/desktop/dist/main/main.mjs");
const VARIABLE_THAT_MAKES_ELECTRON_RUN_AS_PLAIN_NODE = "ELECTRON_RUN_AS_NODE";

export interface HiddenDesktopAppOptions {
  readonly profile: string;
  readonly stateDir: string;
  readonly openFilePath?: string | undefined;
  readonly openFolderPath?: string | undefined;
  readonly launchArguments?: readonly string[] | undefined;
  readonly preparationScript?: string | undefined;
}

function inheritedEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && name !== VARIABLE_THAT_MAKES_ELECTRON_RUN_AS_PLAIN_NODE) {
      environment[name] = value;
    }
  }
  return environment;
}

export const READY_WINDOW_SELECTOR = "[data-ready]";

export function launchHiddenDesktopApp(
  options: HiddenDesktopAppOptions,
): Promise<ElectronApplication> {
  return electron.launch({
    args: [
      ...(options.preparationScript === undefined ? [] : ["-r", options.preparationScript]),
      DESKTOP_MAIN_ENTRY,
      ...(options.launchArguments ?? []),
    ],
    cwd: REPO_ROOT,
    env: {
      ...inheritedEnvironment(),
      IRUDD_HEADLESS_TEST: "1",
      IRUDD_PROFILE: options.profile,
      IRUDD_STATE_DIR: options.stateDir,
      ...(options.openFolderPath === undefined
        ? {}
        : { IRUDD_OPEN_FOLDER: options.openFolderPath }),
      ...(options.openFilePath === undefined ? {} : { IRUDD_OPEN_FILE: options.openFilePath }),
    },
  });
}
