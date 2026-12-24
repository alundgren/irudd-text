import fs from "node:fs/promises";
import path from "node:path";

export function isInside(rootPath: string, filePath: string): boolean {
  const relative = path.relative(rootPath, filePath);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

function hasHiddenPart(relativePath: string): boolean {
  return relativePath.split(/[\\/]/).some((part) => part.startsWith("."));
}

export async function findPreviewFile(rootPath: string, requestedPath: string): Promise<string> {
  if (hasHiddenPart(requestedPath)) {
    throw new Error("Outside the previewed folder.");
  }
  const realRoot = await fs.realpath(rootPath);
  const realPath = await fs.realpath(path.join(rootPath, requestedPath));
  if (!isInside(realRoot, realPath) || hasHiddenPart(path.relative(realRoot, realPath))) {
    throw new Error("Outside the previewed folder.");
  }
  return realPath;
}
