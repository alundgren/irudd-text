import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schedule from "effect/Schedule";
import {
  detectLineEnding,
  detectSaveLineEnding,
  type LineEnding,
  type SaveLineEnding,
} from "@irudd-text/core";
import { toFileError, type AuthorityError } from "../authority-error.ts";

export const TEMPORARY_FILE_PREFIX = ".irudd-tmp-";
const UTF8_BOM_CHAR = "\uFEFF";
const RENAME_RETRIES = 5;
const RENAME_RETRY_DELAYS = Schedule.exponential("25 millis", 1.5);

export interface DiskFileRead {
  readonly rawContent: string;
  readonly lineEnding: LineEnding;
  readonly preferredSaveLineEnding: SaveLineEnding;
  readonly hasBom: boolean;
  readonly readOnly: boolean;
}

export interface DiskFiles {
  readonly readBytes: (filePath: string) => Effect.Effect<Buffer, AuthorityError>;
  readonly replaceContent: (
    filePath: string,
    serialized: string,
  ) => Effect.Effect<void, AuthorityError>;
}

export type WatchFile = (filePath: string, onChange: () => void) => () => void;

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

export const readDiskFile = Effect.fnUntraced(function* (
  filePath: string,
  diskFiles: DiskFiles = nodeDiskFiles,
): Effect.fn.Return<DiskFileRead, AuthorityError> {
  const rawBuffer = yield* diskFiles.readBytes(filePath);
  const { text: decoded, readOnly } = decodeBufferStrict(rawBuffer);
  const hasBom = decoded.startsWith(UTF8_BOM_CHAR);
  const withoutBom = hasBom ? decoded.slice(1) : decoded;
  const lineEnding = detectLineEnding(withoutBom);
  const preferredSaveLineEnding = detectSaveLineEnding(withoutBom);
  return {
    rawContent: withoutBom,
    lineEnding,
    preferredSaveLineEnding,
    hasBom,
    readOnly,
  };
});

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

export function renameWithWindowsRetry(
  tempPath: string,
  targetPath: string,
): Effect.Effect<void, AuthorityError> {
  return Effect.tryPromise({
    try: () => fs.rename(tempPath, targetPath),
    catch: (error) => error,
  }).pipe(
    Effect.retry({
      while: isRetryableRenameError,
      schedule: RENAME_RETRY_DELAYS,
      times: RENAME_RETRIES,
    }),
    Effect.mapError(toFileError),
  );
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

async function writeAndFlush(
  handle: fs.FileHandle,
  serialized: string,
  existingMode: number | undefined,
): Promise<void> {
  await handle.writeFile(serialized, "utf8");
  if (existingMode !== undefined && process.platform !== "win32") {
    await handle.chmod(existingMode & 0o7777);
  }
  await handle.sync();
}

const replaceFileContentAtomic = Effect.fnUntraced(function* (
  filePath: string,
  serialized: string,
): Effect.fn.Return<void, AuthorityError> {
  const { targetPath, existingMode } = yield* Effect.promise(() => resolveWriteTarget(filePath));
  const tempName = `${TEMPORARY_FILE_PREFIX}${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const directory = path.dirname(targetPath);
  const tempPath = path.join(directory, tempName);

  yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: async () => {
        await fs.mkdir(directory, { recursive: true });
        return fs.open(tempPath, "wx", existingMode ?? 0o666);
      },
      catch: toFileError,
    }),
    (handle) =>
      Effect.tryPromise({
        try: () => writeAndFlush(handle, serialized, existingMode),
        catch: toFileError,
      }),
    (handle, written) =>
      Exit.isSuccess(written)
        ? Effect.tryPromise({ try: () => handle.close(), catch: toFileError })
        : Effect.promise(() => handle.close().catch(() => undefined)),
  ).pipe(
    Effect.andThen(renameWithWindowsRetry(tempPath, targetPath)),
    Effect.onError(() =>
      Effect.promise(() => fs.rm(tempPath, { force: true }).catch(() => undefined)),
    ),
  );
}, Effect.uninterruptible);

export const nodeDiskFiles: DiskFiles = {
  readBytes: (filePath) =>
    Effect.tryPromise({ try: () => fs.readFile(filePath), catch: toFileError }),
  replaceContent: replaceFileContentAtomic,
};

export function writeDiskFileAtomic(
  filePath: string,
  normalizedContent: string,
  options: {
    readonly lineEnding: LineEnding;
    readonly preferredSaveLineEnding?: "lf" | "crlf" | undefined;
    readonly hasBom: boolean;
  },
  diskFiles: DiskFiles = nodeDiskFiles,
): Effect.Effect<void, AuthorityError> {
  return diskFiles.replaceContent(filePath, serializeForDisk(normalizedContent, options));
}
