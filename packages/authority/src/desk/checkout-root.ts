import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function realPathOrResolved(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function normalizeForCompare(targetPath: string): string {
  return process.platform === "win32" ? targetPath.toLowerCase() : targetPath;
}

function isRootOrHome(normalized: string, normalizedHome: string): boolean {
  return normalized === normalizedHome || path.dirname(normalized) === normalized;
}

export function checkoutRootOf(folderPath: string): string | undefined {
  const resolved = realPathOrResolved(folderPath);
  const normalizedHome = normalizeForCompare(realPathOrResolved(os.homedir()));
  const normalizedStart = normalizeForCompare(resolved);
  if (isRootOrHome(normalizedStart, normalizedHome)) {
    return undefined;
  }

  let current = resolved;
  while (true) {
    const normalizedCurrent = normalizeForCompare(current);
    if (isRootOrHome(normalizedCurrent, normalizedHome)) {
      return normalizedStart;
    }
    if (fs.existsSync(path.join(current, ".git"))) {
      return normalizedCurrent;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return normalizedStart;
    }
    current = parent;
  }
}

export function folderNameOf(folderPath: string): string {
  const trimmed = path.resolve(folderPath);
  return path.basename(trimmed) || trimmed;
}
