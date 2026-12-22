import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { protocol, session } from "electron";
import { documentUriToFilePath, filePathToDocumentUri } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { PREVIEW_SCHEME } from "../ipc.contract.ts";
import type { AuthorityHost } from "./authority-host.ts";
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
  "webrtc 'block'",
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

function isInside(rootPath: string, filePath: string): boolean {
  const relative = path.relative(rootPath, filePath);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

export class PreviewFiles {
  private readonly host: AuthorityHost;
  private readonly rootsById = new Map<string, string>();

  constructor(host: AuthorityHost) {
    this.host = host;
  }

  install(): void {
    session.defaultSession.protocol.handle(PREVIEW_SCHEME, (request) =>
      this.respond(request.url).catch(() => new Response("Not found", { status: 404 })),
    );
  }

  async urlFor(uri: DocumentUri): Promise<string | null> {
    const filePath = documentUriToFilePath(uri);
    if (filePath === undefined) {
      return null;
    }
    const { folders } = await this.host.client.call("getEditorState", {});
    const rootPath =
      folders
        .map((folder) => folder.rootPath)
        .filter((candidate) => isInside(candidate, filePath))
        .sort((left, right) => right.length - left.length)[0] ?? path.dirname(filePath);
    const relativePath = path.relative(rootPath, filePath).split(path.sep).map(encodeURIComponent);
    return `${PREVIEW_SCHEME}://${this.idForRoot(rootPath)}/${relativePath.join("/")}`;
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
    const filePath = await this.findAllowedFile(hostname, decodeURIComponent(pathname));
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
      },
    });
  }

  private async findAllowedFile(rootId: string, requestedPath: string): Promise<string> {
    const rootPath = this.rootsById.get(rootId);
    const segments = requestedPath.split("/").filter((segment) => segment.length > 0);
    if (rootPath === undefined || segments.some((segment) => segment.startsWith("."))) {
      throw new Error("Outside the previewed folder.");
    }
    const realPath = await fs.realpath(path.join(rootPath, ...segments));
    if (!isInside(await fs.realpath(rootPath), realPath)) {
      throw new Error("Outside the previewed folder.");
    }
    return realPath;
  }

  private async readContent(
    filePath: string,
    extension: string,
  ): Promise<string | Uint8Array<ArrayBuffer>> {
    if (!EDITABLE_EXTENSIONS.has(extension)) {
      return new Uint8Array(await fs.readFile(filePath));
    }
    const snapshot = await this.host.client.call("getBufferSnapshot", {
      uri: filePathToDocumentUri(filePath),
    });
    const text = snapshot?.content ?? (await fs.readFile(filePath, "utf8"));
    return PAGE_EXTENSIONS.has(extension) ? addPageScript(text) : text;
  }
}
