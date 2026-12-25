import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DocumentScheme, DocumentUri } from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";

const VALID_SCHEMES = new Set<DocumentScheme>(["file", "untitled"]);

export function canonicalizeFilePath(absolutePath: string): string {
  try {
    return fs.realpathSync.native(absolutePath);
  } catch {
    const parent = path.dirname(absolutePath);
    if (parent === absolutePath) {
      return path.resolve(absolutePath);
    }
    const baseName = path.basename(absolutePath);
    try {
      return path.join(fs.realpathSync.native(parent), baseName);
    } catch {
      return path.resolve(absolutePath);
    }
  }
}

export function comparablePath(anyPath: string): string {
  const resolved = path.resolve(anyPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function canonicalPathToDocumentUri(canonicalPath: string): DocumentUri {
  return pathToFileURL(canonicalPath).href as DocumentUri;
}

export function filePathToDocumentUri(filePath: string): DocumentUri {
  return canonicalPathToDocumentUri(canonicalizeFilePath(filePath));
}

export function documentUriToFilePath(uri: DocumentUri): string | undefined {
  if (!uri.startsWith("file:")) {
    return undefined;
  }
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

export function isDocumentUri(value: string): value is DocumentUri {
  const colonIndex = value.indexOf(":");
  if (colonIndex <= 0) {
    return false;
  }
  const scheme = value.slice(0, colonIndex) as DocumentScheme;
  return VALID_SCHEMES.has(scheme);
}

export function normalizeTargetToFilePath(pathOrUri: string): string | undefined {
  if (pathOrUri.startsWith("file:")) {
    const fromUri = documentUriToFilePath(pathOrUri as DocumentUri);
    return fromUri ? canonicalizeFilePath(fromUri) : undefined;
  }
  if (isDocumentUri(pathOrUri)) {
    return undefined;
  }
  if (!path.isAbsolute(pathOrUri)) {
    throw new AuthorityError({
      code: "invalid_target",
      message: `Path must be absolute: ${pathOrUri}`,
    });
  }
  return canonicalizeFilePath(pathOrUri);
}
