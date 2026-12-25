import fs from "node:fs";
import path from "node:path";

const FILE_IN_BUILD = /^(.+)[\\/]builds[\\/][0-9a-f]{40}[\\/](.+)$/;

export interface ServerProgram {
  readonly command: string;
  readonly script: string;
}

export interface ServerFinder {
  readonly ownServer: ServerProgram;
  readonly findServer: () => ServerProgram | undefined;
}

function sameFileInCurrentBuild(file: string): string | undefined {
  const [, root, place] = FILE_IN_BUILD.exec(file) ?? [];
  if (root === undefined || place === undefined) {
    return file;
  }
  try {
    const found = path.join(fs.realpathSync(path.join(root, "current")), place);
    return fs.existsSync(found) ? found : undefined;
  } catch {
    return undefined;
  }
}

export function createServerFinder(
  relayScript: string,
  command: string = process.execPath,
): ServerFinder {
  const script = path.join(path.dirname(relayScript), `mcp-server${path.extname(relayScript)}`);
  return {
    ownServer: { command, script },
    findServer: () => {
      const currentScript = sameFileInCurrentBuild(script);
      const currentCommand = sameFileInCurrentBuild(command);
      return currentScript === undefined || currentCommand === undefined
        ? undefined
        : { command: currentCommand, script: currentScript };
    },
  };
}
