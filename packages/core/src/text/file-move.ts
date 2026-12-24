import type { DocumentUri } from "./types.ts";

export interface FileMove {
  readonly from: DocumentUri;
  readonly to: DocumentUri;
}

export function isInFolder(uri: DocumentUri, folderUri: DocumentUri): boolean {
  return uri.startsWith(`${folderUri.replace(/\/$/, "")}/`);
}

export function uriAfterMove(uri: DocumentUri, { from, to }: FileMove): DocumentUri {
  if (uri === from) {
    return to;
  }
  return isInFolder(uri, from) ? (`${to}${uri.slice(from.length)}` as DocumentUri) : uri;
}
