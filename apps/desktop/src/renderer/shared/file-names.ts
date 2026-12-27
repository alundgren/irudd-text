import type { SheetView } from "@irudd-text/authority";
import { isInFolder, type DocumentUri } from "@irudd-text/core";

export type PreviewKind = "markdown" | "page" | "picture";

const PREVIEW_KINDS: readonly (readonly [RegExp, PreviewKind])[] = [
  [/\.(?:md|markdown)$/i, "markdown"],
  [/\.html?$/i, "page"],
  [/\.(?:svg|png|jpe?g|gif|webp|avif|ico)$/i, "picture"],
];
const PICTURE_WITHOUT_TEXT = /\.(?:png|jpe?g|gif|webp|avif|ico)$/i;

export function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function fileNameOf(uri: DocumentUri): string {
  return uri.startsWith("untitled:") ? "New file" : decoded(uri.slice(uri.lastIndexOf("/") + 1));
}

export function folderPathOf(uri: DocumentUri, rootUri: DocumentUri | undefined): string {
  if (uri.startsWith("untitled:")) {
    return "Not saved yet";
  }
  const folderUri = uri.slice(0, uri.lastIndexOf("/"));
  if (rootUri !== undefined && (folderUri === rootUri || folderUri.startsWith(`${rootUri}/`))) {
    return decoded(folderUri.slice(rootUri.length + 1));
  }
  return decoded(folderUri.replace(/^file:\/\/\/(?=[A-Za-z]:)|^file:\/\//, ""));
}

export function isGuest(uri: DocumentUri, rootUri: DocumentUri | undefined): boolean {
  return rootUri !== undefined && !uri.startsWith("untitled:") && !isInFolder(uri, rootUri);
}

export function filePathOf(uri: DocumentUri): string {
  const location = decoded(uri.slice("file://".length));
  if (/^\/[A-Za-z]:/.test(location)) {
    return location.slice(1).replaceAll("/", "\\");
  }
  return location.startsWith("/") ? location : `\\\\${location.replaceAll("/", "\\")}`;
}

export function lastNameIn(path: string): string {
  return path.split(/[/\\]/).findLast((name) => name.length > 0) ?? path;
}

export function parentPathOf(path: string): string {
  const parent = path.slice(0, path.length - lastNameIn(path).length);
  return /^(?:[A-Za-z]:)?[/\\]$/.test(parent) ? parent : parent.slice(0, -1);
}

export function pathFromHome(path: string, homePath: string): string {
  const isAtHome = path === homePath || /^[/\\]/.test(path.slice(homePath.length));
  return homePath.length > 0 && path.startsWith(homePath) && isAtHome
    ? `~${path.slice(homePath.length)}`
    : path;
}

export function relativePathOf(path: string, rootPath: string): string {
  return path.slice(rootPath.length).replace(/^[/\\]/, "");
}

export function pathInFolder(uri: DocumentUri, rootUri: DocumentUri | undefined): string {
  const folder = folderPathOf(uri, rootUri);
  return folder.length === 0 ? fileNameOf(uri) : `${folder}/${fileNameOf(uri)}`;
}

export function uriInFolder(rootUri: DocumentUri, relativePath: string): DocumentUri {
  const escaped = relativePath.replace(/[%?#]/g, encodeURIComponent);
  return new URL(`${rootUri}/${escaped}`).href as DocumentUri;
}

export function previewKindOf(uri: DocumentUri): PreviewKind | undefined {
  const name = fileNameOf(uri);
  return PREVIEW_KINDS.find(([pattern]) => pattern.test(name))?.[1];
}

export function hasNoText(uri: DocumentUri): boolean {
  return PICTURE_WITHOUT_TEXT.test(uri);
}

export function firstViewOf(uri: DocumentUri): SheetView {
  return previewKindOf(uri) === undefined ? "text" : "preview";
}
