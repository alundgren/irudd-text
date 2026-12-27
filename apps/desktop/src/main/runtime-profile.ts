import path from "node:path";
import { APP_NAME } from "./installation/installation-files.ts";

const DEV_APP_NAME = `${APP_NAME}-dev`;
const DEV_PROFILE_NAME = "dev";
const ELECTRON_USER_DATA_FOLDER = "electron-user-data";

export interface RuntimeProfile {
  readonly appName: string;
  readonly userDataDir: string | undefined;
  readonly authorityEnv: Readonly<Record<string, string | undefined>>;
}

export function resolveRuntimeProfile(options: {
  readonly isPackaged: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
}): RuntimeProfile {
  const givenStateDir = options.env["IRUDD_STATE_DIR"];
  const stateDir = givenStateDir ? path.resolve(givenStateDir) : undefined;
  const env = stateDir ? { ...options.env, IRUDD_STATE_DIR: stateDir } : options.env;
  const userDataDir = stateDir ? path.join(stateDir, ELECTRON_USER_DATA_FOLDER) : undefined;

  if (options.isPackaged) {
    return {
      appName: APP_NAME,
      userDataDir,
      authorityEnv: env,
    };
  }

  const authorityEnv = env["IRUDD_PROFILE"] ? env : { ...env, IRUDD_PROFILE: DEV_PROFILE_NAME };

  return {
    appName: DEV_APP_NAME,
    userDataDir,
    authorityEnv,
  };
}
