import { opendir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import * as Effect from "effect/Effect";
import { AuthorityError } from "../authority-error.ts";

const lastLookByArea = new Map<string, Promise<void>>();

function areaMacAsksAbout(folderPath: string): string {
  const [first] = path.relative(homedir(), folderPath).split(path.sep);
  return first && first !== ".." ? path.join(homedir(), first) : folderPath;
}

async function lookInside(folderPath: string): Promise<void> {
  const folder = await opendir(folderPath);
  await folder.close();
}

async function waitForMacFolderPermission(folderPath: string): Promise<void> {
  if (process.platform !== "darwin") {
    return;
  }
  const area = areaMacAsksAbout(folderPath);
  const look = (lastLookByArea.get(area) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => lookInside(folderPath));
  lastLookByArea.set(area, look);
  try {
    await look;
  } finally {
    if (lastLookByArea.get(area) === look) {
      lastLookByArea.delete(area);
    }
  }
}

export function macFolderPermission(folderPath: string): Effect.Effect<void, AuthorityError> {
  return Effect.tryPromise({
    try: () => waitForMacFolderPermission(folderPath),
    catch: (error) => error as NodeJS.ErrnoException,
  }).pipe(
    Effect.catch((error) =>
      error.code === "EPERM"
        ? Effect.fail(
            new AuthorityError({
              code: "folder_not_allowed",
              message: `macOS does not let irudd-text use ${folderPath}. Allow it in System Settings → Privacy & Security → Files & Folders.`,
            }),
          )
        : Effect.void,
    ),
  );
}
