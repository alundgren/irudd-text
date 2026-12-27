import fs from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { comparablePath } from "./uri.ts";

async function isRepository(folderPath: string): Promise<boolean> {
  return fs.stat(path.join(folderPath, ".git")).then(
    () => true,
    () => false,
  );
}

export async function folderAround(filePath: string, homePath = homedir()): Promise<string> {
  const ownFolder = path.dirname(filePath);
  const home = comparablePath(homePath);
  let candidate = ownFolder;
  while (comparablePath(candidate) !== home && path.dirname(candidate) !== candidate) {
    if (await isRepository(candidate)) {
      return candidate;
    }
    candidate = path.dirname(candidate);
  }
  return ownFolder;
}
