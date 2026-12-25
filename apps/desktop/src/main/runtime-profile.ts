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
  const explicitStateDir = options.env["IRUDD_STATE_DIR"];
  const userDataDir = explicitStateDir
    ? path.join(path.resolve(explicitStateDir), ELECTRON_USER_DATA_FOLDER)
    : undefined;

  if (options.isPackaged) {
    return {
      appName: APP_NAME,
      userDataDir,
      authorityEnv: options.env,
    };
  }

  const authorityEnv = options.env["IRUDD_PROFILE"]
    ? options.env
    : { ...options.env, IRUDD_PROFILE: DEV_PROFILE_NAME };

  return {
    appName: DEV_APP_NAME,
    userDataDir,
    authorityEnv,
  };
}
