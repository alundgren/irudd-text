import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { protocol, session } from "electron";
import {
  documentUriToFilePath,
  filePathToDocumentUri,
  type AuthorityEvent,
  type AuthorityIpcClient,
} from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { PREVIEW_SCHEME } from "../ipc.contract.ts";
import { findPreviewFile, isInside } from "./preview-files.ts";
import { PREVIEW_PAGE_SCRIPT } from "./preview-page-script.ts";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
const EDITABLE_EXTENSIONS = new Set([".html", ".htm", ".css", ".js", ".mjs", ".json", ".svg"]);
const PAGE_EXTENSIONS = new Set([".html", ".htm"]);
const LOCAL_ONLY_POLICY = [
  `default-src ${PREVIEW_SCHEME}: data: blob: 'unsafe-inline' 'unsafe-eval'`,
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "worker-src 'none'",
].join("; ");
const PAGE_START_PATTERN = /<head[^>]*>|<html[^>]*>|<!doctype[^>]*>/gi;

export function registerPreviewScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PREVIEW_SCHEME,
      privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: false },
    },
  ]);
}

function addPageScript(html: string): string {
  const lastStartTag = [...html.slice(0, 5_000).matchAll(PAGE_START_PATTERN)].at(-1);
  const at = lastStartTag ? lastStartTag.index + lastStartTag[0].length : 0;
  return `${html.slice(0, at)}<script>${PREVIEW_PAGE_SCRIPT}</script>${html.slice(at)}`;
}

export class PreviewFiles {
  private readonly authorityClient: () => Promise<AuthorityIpcClient>;
  private readonly rootsById = new Map<string, string>();
  private readonly knownFolders = new Map<string, string>();
  private foldersHydrated = false;

  constructor(authorityClient: () => Promise<AuthorityIpcClient>) {
    this.authorityClient = authorityClient;
  }

  install(): void {
    session.defaultSession.protocol.handle(PREVIEW_SCHEME, (request) =>
      this.respond(request.url).catch(() => new Response("Not found", { status: 404 })),
    );
  }

  follow(event: AuthorityEvent): void {
    if (event.kind === "folder_opened") {
      this.knownFolders.set(event.folder.folderId, event.folder.rootPath);
    } else if (event.kind === "entry_moved") {
      for (const folder of event.folders) {
        this.knownFolders.set(folder.folderId, folder.rootPath);
      }
    }
  }

  async urlFor(uri: DocumentUri): Promise<string | null> {
    const filePath = documentUriToFilePath(uri);
    if (filePath === undefined) {
      return null;
    }
    if (!this.foldersHydrated) {
      const client = await this.authorityClient();
      const { folders } = await client.call("getEditorState", {});
      for (const folder of folders) {
        if (!this.knownFolders.has(folder.folderId)) {
          this.knownFolders.set(folder.folderId, folder.rootPath);
        }
      }
      this.foldersHydrated = true;
    }
    let rootPath: string | undefined;
    for (const candidate of this.knownFolders.values()) {
      if (isInside(candidate, filePath) && (!rootPath || candidate.length > rootPath.length)) {
        rootPath = candidate;
      }
    }
    const chosenRoot = rootPath ?? path.dirname(filePath);
    const relativePath = path
      .relative(chosenRoot, filePath)
      .split(path.sep)
      .map(encodeURIComponent);
    return `${PREVIEW_SCHEME}://${this.idForRoot(chosenRoot)}/${relativePath.join("/")}`;
  }

  private idForRoot(rootPath: string): string {
    for (const [id, knownPath] of this.rootsById) {
      if (knownPath === rootPath) {
        return id;
      }
    }
    const id = crypto.randomBytes(12).toString("hex");
    this.rootsById.set(id, rootPath);
    return id;
  }

  private async respond(url: string): Promise<Response> {
    const { hostname, pathname } = new URL(url);
    const rootPath = this.rootsById.get(hostname);
    if (rootPath === undefined) {
      throw new Error("Not a previewed folder.");
    }
    const filePath = await findPreviewFile(rootPath, decodeURIComponent(pathname));
    const extension = path.extname(filePath).toLowerCase();
    const contentType = CONTENT_TYPES[extension];
    if (contentType === undefined) {
      return new Response("Not shown in previews", { status: 403 });
    }
    const content = await this.readContent(filePath, extension);
    return new Response(content, {
      headers: {
        "Content-Type": contentType,
        "Content-Security-Policy": LOCAL_ONLY_POLICY,
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-DNS-Prefetch-Control": "off",
      },
    });
  }

  private async readContent(
    filePath: string,
    extension: string,
  ): Promise<string | Uint8Array<ArrayBuffer>> {
    if (!EDITABLE_EXTENSIONS.has(extension)) {
      return new Uint8Array(await fs.readFile(filePath));
    }
    const client = await this.authorityClient();
    const snapshot = await client.call("getBufferSnapshot", {
      uri: filePathToDocumentUri(filePath),
    });
    const text = snapshot?.content ?? (await fs.readFile(filePath, "utf8"));
    return PAGE_EXTENSIONS.has(extension) ? addPageScript(text) : text;
  }
}
