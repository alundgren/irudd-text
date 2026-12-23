import type { SheetView } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";

export type PreviewKind = "markdown" | "page" | "picture";

const PREVIEW_KINDS: readonly (readonly [RegExp, PreviewKind])[] = [
  [/\.(?:md|markdown)$/i, "markdown"],
  [/\.html?$/i, "page"],
  [/\.(?:svg|png|jpe?g|gif|webp|avif|ico)$/i, "picture"],
];
const PICTURE_WITHOUT_TEXT = /\.(?:png|jpe?g|gif|webp|avif|ico)$/i;

function decoded(part: string): string {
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

export function isInFolder(uri: DocumentUri, rootUri: DocumentUri): boolean {
  return uri.startsWith(`${rootUri.replace(/\/$/, "")}/`);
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
