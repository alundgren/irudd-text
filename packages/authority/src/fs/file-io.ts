import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { detectLineEnding, normalizeLineEndings, type LineEnding } from "@irudd-text/core";

const UTF8_BOM_CHAR = "\uFEFF";
const RENAME_MAX_ATTEMPTS = 6;
const RENAME_BASE_DELAY_MS = 25;

export interface DiskFileRead {
  readonly content: string;
  readonly rawContent: string;
  readonly lineEnding: LineEnding;
  readonly preferredSaveLineEnding: "lf" | "crlf";
  readonly hasBom: boolean;
  readonly readOnly: boolean;
}

export interface DiskFiles {
  readonly readBytes: (filePath: string) => Promise<Buffer>;
  readonly replaceContent: (filePath: string, serialized: string) => Promise<void>;
}

export type WatchFile = (filePath: string, onChange: () => void) => () => void;

const LINE_FEED_CHAR_CODE = 10;
const CARRIAGE_RETURN_CHAR_CODE = 13;

function detectMajorityLineEnding(rawContent: string): "lf" | "crlf" {
  let crlfCount = 0;
  let lfOnlyCount = 0;
  for (let index = 0; index < rawContent.length; index++) {
    const charCode = rawContent.charCodeAt(index);
    if (charCode === CARRIAGE_RETURN_CHAR_CODE) {
      if (rawContent.charCodeAt(index + 1) === LINE_FEED_CHAR_CODE) {
        crlfCount++;
        index++;
      }
    } else if (charCode === LINE_FEED_CHAR_CODE) {
      lfOnlyCount++;
    }
  }
  return crlfCount > lfOnlyCount ? "crlf" : "lf";
}

function decodeBufferStrict(rawBuffer: Buffer): {
  readonly text: string;
  readonly readOnly: boolean;
} {
  const hasNulByte = rawBuffer.includes(0);
  try {
    const strictDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const decoded = strictDecoder.decode(rawBuffer);
    return { text: decoded, readOnly: hasNulByte };
  } catch {
    const lossyDecoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
    return { text: lossyDecoder.decode(rawBuffer), readOnly: true };
  }
}

export async function readDiskFile(
  filePath: string,
  diskFiles: DiskFiles = nodeDiskFiles,
): Promise<DiskFileRead> {
  const rawBuffer = await diskFiles.readBytes(filePath);
  const { text: decoded, readOnly } = decodeBufferStrict(rawBuffer);
  const hasBom = decoded.startsWith(UTF8_BOM_CHAR);
  const withoutBom = hasBom ? decoded.slice(1) : decoded;
  const lineEnding = detectLineEnding(withoutBom);
  const preferredSaveLineEnding =
    lineEnding === "crlf"
      ? "crlf"
      : lineEnding === "lf" || lineEnding === "cr"
        ? "lf"
        : detectMajorityLineEnding(withoutBom);
  const normalized = normalizeLineEndings(withoutBom);
  return {
    content: normalized,
    rawContent: withoutBom,
    lineEnding,
    preferredSaveLineEnding,
    hasBom,
    readOnly,
  };
}

export function serializeForDisk(
  normalizedContent: string,
  options: {
    readonly lineEnding: LineEnding;
    readonly preferredSaveLineEnding?: "lf" | "crlf" | undefined;
    readonly hasBom: boolean;
  },
): string {
  const targetEnding =
    options.lineEnding === "mixed" || options.lineEnding === "cr"
      ? (options.preferredSaveLineEnding ?? "lf")
      : options.lineEnding;
  const withLineEndings =
    targetEnding === "crlf" ? normalizedContent.replace(/\n/g, "\r\n") : normalizedContent;
  return options.hasBom ? `${UTF8_BOM_CHAR}${withLineEndings}` : withLineEndings;
}

function isRetryableRenameError(error: unknown): boolean {
  if (process.platform !== "win32" || typeof error !== "object" || error === null) {
    return false;
  }
  const code = (error as { readonly code?: unknown }).code;
  return code === "EPERM" || code === "EBUSY" || code === "EACCES";
}

async function renameWithWindowsRetry(tempPath: string, targetPath: string): Promise<void> {
  for (let attempt = 1; attempt <= RENAME_MAX_ATTEMPTS; attempt++) {
    try {
      await fs.rename(tempPath, targetPath);
      return;
    } catch (error) {
      if (!isRetryableRenameError(error) || attempt === RENAME_MAX_ATTEMPTS) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, RENAME_BASE_DELAY_MS * attempt));
    }
  }
}

async function resolveWriteTarget(filePath: string): Promise<{
  readonly targetPath: string;
  readonly existingMode: number | undefined;
}> {
  try {
    const resolvedTarget = await fs.realpath(filePath);
    const stats = await fs.stat(resolvedTarget);
    return { targetPath: resolvedTarget, existingMode: stats.mode };
  } catch {
    return { targetPath: filePath, existingMode: undefined };
  }
}

async function replaceFileContentAtomic(filePath: string, serialized: string): Promise<void> {
  const { targetPath, existingMode } = await resolveWriteTarget(filePath);
  const directory = path.dirname(targetPath);
  const tempName = `.irudd-tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const tempPath = path.join(directory, tempName);
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(tempPath, "wx", existingMode ?? 0o666);
    await handle.writeFile(serialized, "utf8");
    if (existingMode !== undefined && process.platform !== "win32") {
      await handle.chmod(existingMode & 0o7777);
    }
    await handle.sync();
    await handle.close();
    handle = undefined;
    await renameWithWindowsRetry(tempPath, targetPath);
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => undefined);
    }
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export const nodeDiskFiles: DiskFiles = {
  readBytes: (filePath) => fs.readFile(filePath),
  replaceContent: replaceFileContentAtomic,
};

export async function writeDiskFileAtomic(
  filePath: string,
  normalizedContent: string,
  options: {
    readonly lineEnding: LineEnding;
    readonly preferredSaveLineEnding?: "lf" | "crlf" | undefined;
    readonly hasBom: boolean;
  },
  diskFiles: DiskFiles = nodeDiskFiles,
): Promise<void> {
  await diskFiles.replaceContent(filePath, serializeForDisk(normalizedContent, options));
}
