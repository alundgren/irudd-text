import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DocumentScheme, DocumentUri } from "@irudd-text/core";

const VALID_SCHEMES = new Set<DocumentScheme>(["file", "untitled", "git"]);

export function filePathToDocumentUri(filePath: string): DocumentUri {
  const resolved = path.resolve(filePath);
  return pathToFileURL(resolved).href as DocumentUri;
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
    return documentUriToFilePath(pathOrUri as DocumentUri);
  }
  if (isDocumentUri(pathOrUri)) {
    return undefined;
  }
  return path.resolve(pathOrUri);
}
