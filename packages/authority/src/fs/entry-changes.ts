import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import type { DocumentUri } from "@irudd-text/core";
import { AuthorityError, toFileError } from "../authority-error.ts";
import { renameWithWindowsRetry } from "./file-io.ts";
import { canonicalizeFilePath, documentUriToFilePath } from "./uri.ts";

const PARTS_OF_A_PATH = /[/\\]/;
const NOT_ALLOWED_ON_WINDOWS = /[<>:"|?*]|[. ]$/;
const DEVICE_NAMES_ON_WINDOWS = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export interface EntryOnDisk {
  readonly path: string;
  readonly uri: DocumentUri;
}

function invalidTarget(message: string): AuthorityError {
  return new AuthorityError({ code: "invalid_target", message });
}

function alreadyExists(name: string): AuthorityError {
  return new AuthorityError({
    code: "already_exists",
    message: `There is already something named ${name} there.`,
  });
}

function entryAt(entryPath: string): EntryOnDisk {
  return { path: entryPath, uri: pathToFileURL(entryPath).href as DocumentUri };
}

function toAbsolutePath(pathOrUri: string): Effect.Effect<string, AuthorityError> {
  const filePath = documentUriToFilePath(pathOrUri as DocumentUri) ?? pathOrUri;
  return path.isAbsolute(filePath)
    ? Effect.succeed(filePath)
    : Effect.fail(invalidTarget(`Path must be absolute: ${pathOrUri}`));
}

function describeProblemWithName(name: string): string | undefined {
  if (name.trim().length === 0 || name === "." || name === "..") {
    return "A name is needed.";
  }
  if (PARTS_OF_A_PATH.test(name) || name.includes("\0")) {
    return "A name cannot contain / or \\.";
  }
  if (process.platform !== "win32") {
    return undefined;
  }
  if (NOT_ALLOWED_ON_WINDOWS.test(name)) {
    return 'On Windows a name cannot contain < > : " | ? * or end with a dot or a space.';
  }
  return DEVICE_NAMES_ON_WINDOWS.test(name)
    ? `Windows keeps the name ${name} for itself.`
    : undefined;
}

function checkName(name: string): Effect.Effect<void, AuthorityError> {
  const problem = describeProblemWithName(name);
  return problem === undefined ? Effect.void : Effect.fail(invalidTarget(problem));
}

function createAt(
  folderPathOrUri: string,
  name: string,
  create: (entryPath: string) => Promise<unknown>,
): Effect.Effect<EntryOnDisk, AuthorityError> {
  return checkName(name).pipe(
    Effect.andThen(toAbsolutePath(folderPathOrUri)),
    Effect.flatMap((folderPath) => {
      const entry = entryAt(path.join(canonicalizeFilePath(folderPath), name));
      return Effect.tryPromise({
        try: () => create(entry.path),
        catch: (error) =>
          (error as NodeJS.ErrnoException).code === "EEXIST"
            ? alreadyExists(name)
            : toFileError(error),
      }).pipe(Effect.as(entry));
    }),
  );
}

export function createFileOnDisk(
  folderPath: string,
  name: string,
): Effect.Effect<EntryOnDisk, AuthorityError> {
  return createAt(folderPath, name, (entryPath) => fs.writeFile(entryPath, "", { flag: "wx" }));
}

export function createFolderOnDisk(
  folderPath: string,
  name: string,
): Effect.Effect<EntryOnDisk, AuthorityError> {
  return createAt(folderPath, name, (entryPath) => fs.mkdir(entryPath));
}

export const findEntryOnDisk = Effect.fnUntraced(function* (
  pathOrUri: string,
): Effect.fn.Return<EntryOnDisk, AuthorityError> {
  const asked = yield* toAbsolutePath(pathOrUri);
  const ownPath = path.join(canonicalizeFilePath(path.dirname(asked)), path.basename(asked));
  const stats = yield* Effect.tryPromise({ try: () => fs.lstat(ownPath), catch: toFileError });
  return entryAt(stats.isSymbolicLink() ? ownPath : canonicalizeFilePath(ownPath));
});

export function requireNothingAt(entryPath: string): Effect.Effect<void, AuthorityError> {
  return Effect.promise(() =>
    fs.lstat(entryPath).then(
      () => true,
      () => false,
    ),
  ).pipe(
    Effect.flatMap((isThere) =>
      isThere ? Effect.fail(alreadyExists(path.basename(entryPath))) : Effect.void,
    ),
  );
}

async function isTaken(fromPath: string, toPath: string): Promise<boolean> {
  const there = await fs.lstat(toPath, { bigint: true }).catch(() => undefined);
  if (!there) {
    return false;
  }
  const own = await fs.lstat(fromPath, { bigint: true });
  const onlyCaseChanges = fromPath.toLowerCase() === toPath.toLowerCase();
  return !onlyCaseChanges || there.ino !== own.ino || there.dev !== own.dev;
}

export const findNewPlace = Effect.fnUntraced(function* (
  entry: EntryOnDisk,
  name: string,
): Effect.fn.Return<EntryOnDisk, AuthorityError> {
  yield* checkName(name);
  const renamed = entryAt(path.join(path.dirname(entry.path), name));
  const taken = yield* Effect.tryPromise({
    try: () => isTaken(entry.path, renamed.path),
    catch: toFileError,
  });
  return taken ? yield* alreadyExists(name) : renamed;
});

export function renameOnDisk(
  from: EntryOnDisk,
  to: EntryOnDisk,
): Effect.Effect<void, AuthorityError> {
  return renameWithWindowsRetry(from.path, to.path);
}
