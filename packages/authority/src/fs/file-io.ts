import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { detectLineEnding, type LineEnding } from "@irudd-text/core";

const UTF8_BOM_CHAR = "\uFEFF";

export interface DiskFileRead {
  readonly content: string;
  readonly rawContent: string;
  readonly lineEnding: LineEnding;
  readonly hasBom: boolean;
}

export async function readDiskFile(filePath: string): Promise<DiskFileRead> {
  const rawBuffer = await fs.readFile(filePath);
  const decoded = rawBuffer.toString("utf8");
  const hasBom = decoded.startsWith(UTF8_BOM_CHAR);
  const withoutBom = hasBom ? decoded.slice(1) : decoded;
  const lineEnding = detectLineEnding(withoutBom);
  const normalized = withoutBom.replace(/\r\n/g, "\n");
  return {
    content: normalized,
    rawContent: withoutBom,
    lineEnding,
    hasBom,
  };
}

export function serializeForDisk(
  normalizedContent: string,
  options: {
    readonly lineEnding: LineEnding;
    readonly hasBom: boolean;
  },
): string {
  const withLineEndings =
    options.lineEnding === "crlf" ? normalizedContent.replace(/\n/g, "\r\n") : normalizedContent;
  return options.hasBom ? `${UTF8_BOM_CHAR}${withLineEndings}` : withLineEndings;
}

export async function writeDiskFileAtomic(
  filePath: string,
  normalizedContent: string,
  options: {
    readonly lineEnding: LineEnding;
    readonly hasBom: boolean;
  },
): Promise<void> {
  const directory = path.dirname(filePath);
  const tempName = `.irudd-tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const tempPath = path.join(directory, tempName);
  const serialized = serializeForDisk(normalizedContent, options);
  try {
    await fs.writeFile(tempPath, serialized, "utf8");
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
