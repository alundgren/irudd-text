import crypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import {
  RopeText,
  applyDiskUpdate,
  createDocumentState,
  isDirty,
  markDocumentSavedAt,
  normalizeLineEndings,
  type DocumentState,
  type DocumentUri,
  type RevisionCommit,
  type Text,
} from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import {
  readDiskFile,
  writeDiskFileAtomic,
  type DiskFileRead,
  type DiskFiles,
} from "../fs/file-io.ts";
import type { PersistedRecoveryBuffer, RecoveryStore } from "../persistence/recovery-store.ts";
import type { SaveBufferResult } from "./authority-types.ts";

export interface LoadedFile {
  readonly state: DocumentState;
  readonly recoveredFromStore: boolean;
}

export const loadInitialFileState = Effect.fnUntraced(function* (
  store: RecoveryStore,
  diskFiles: DiskFiles,
  uri: DocumentUri,
  filePath: string,
  movedRecovery?: PersistedRecoveryBuffer,
): Effect.fn.Return<LoadedFile, AuthorityError> {
  const diskRead = yield* Effect.result(readDiskFile(filePath, diskFiles));
  const recovered = movedRecovery ?? store.getRecoveryBuffer(uri);
  const loadId = crypto.randomUUID();

  if (
    recovered?.dirty &&
    (Result.isSuccess(diskRead) || diskRead.failure.code === "file_not_found")
  ) {
    const recoveredState = createDocumentState({
      uri,
      loadId,
      content: recovered.content,
      lineEnding: recovered.lineEnding,
      hasBom: recovered.hasBom,
      knownFileText: Result.isSuccess(diskRead) ? recovered.knownFileText : "",
      initialRev: recovered.rev,
    });
    const state = Result.isSuccess(diskRead)
      ? applyDiskUpdate(recoveredState, diskRead.success.rawContent, Date.now(), {
          hasBom: diskRead.success.hasBom,
          readOnly: diskRead.success.readOnly,
        }).state
      : recoveredState;
    return { state, recoveredFromStore: true };
  }
  const diskFile = yield* Effect.fromResult(diskRead);
  const state = createDocumentState({
    uri,
    loadId,
    content: diskFile.rawContent,
    readOnly: diskFile.readOnly,
    lineEnding: diskFile.preferredSaveLineEnding,
    hasBom: diskFile.hasBom,
  });
  return { state, recoveredFromStore: false };
});

export function tryReadDiskFile(
  diskFiles: DiskFiles,
  filePath: string,
): Effect.Effect<DiskFileRead | undefined> {
  return readDiskFile(filePath, diskFiles).pipe(Effect.orElseSucceed(() => undefined));
}

export function persistDocumentRecovery(store: RecoveryStore, state: DocumentState): boolean {
  try {
    if (isDirty(state)) {
      store.saveRecoveryBuffer({
        uri: state.uri,
        content: state.text.toString(),
        knownFileText: state.knownFileText.toString(),
        lineEnding: state.lineEnding,
        hasBom: state.hasBom,
        dirty: true,
        rev: state.rev,
        updatedAtMs: Date.now(),
      });
    } else {
      store.deleteRecoveryBuffer(state.uri);
    }
    return true;
  } catch {
    return false;
  }
}

export function persistCommitForRecovery(
  store: RecoveryStore,
  previous: DocumentState | undefined,
  state: DocumentState,
  commit: RevisionCommit,
): boolean {
  const onlyTextChanged =
    previous !== undefined &&
    previous.knownFileText === state.knownFileText &&
    previous.lineEnding === state.lineEnding &&
    previous.hasBom === state.hasBom;
  if (onlyTextChanged && isDirty(state)) {
    try {
      if (store.appendRecoveryEdit(state.uri, commit.rev, commit.changes)) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return persistDocumentRecovery(store, state);
}

export interface SaveExecutionContext {
  readonly diskFiles: DiskFiles;
  readonly uri: DocumentUri;
  readonly filePath: string;
  readonly force: boolean;
  readonly getLatestState: () => DocumentState | undefined;
  readonly onConflictDetected: (diskText: Text, detectedAtMs: number, readOnly: boolean) => void;
  readonly onSavedState: (updatedState: DocumentState) => void;
}

export const executeSafeBufferSave = Effect.fnUntraced(function* (
  context: SaveExecutionContext,
): Effect.fn.Return<SaveBufferResult, AuthorityError> {
  const initial = context.getLatestState();
  if (!initial) {
    return yield* new AuthorityError({
      code: "buffer_not_open",
      message: `Buffer is not open: ${context.uri}`,
    });
  }
  if (initial.readOnly) {
    return {
      uri: context.uri,
      loadId: initial.loadId,
      rev: initial.rev,
      saved: false,
      conflict: false,
      error: `Buffer ${context.uri} is read-only.`,
    };
  }
  if (initial.diskConflict !== undefined && !context.force) {
    return {
      uri: context.uri,
      loadId: initial.loadId,
      rev: initial.rev,
      saved: false,
      conflict: true,
      error: "Buffer has an unresolved disk conflict; reload or pass force to overwrite.",
    };
  }
  const writtenText = initial.text;
  const savedRev = initial.rev;
  const lineEnding = initial.lineEnding;
  const hasBom = initial.hasBom;
  const getStateOfThisLoad = (): DocumentState | undefined => {
    const latest = context.getLatestState();
    return latest?.loadId === initial.loadId ? latest : undefined;
  };

  if (!context.force) {
    const currentDisk = yield* tryReadDiskFile(context.diskFiles, context.filePath);
    const diskText = currentDisk && RopeText.of(normalizeLineEndings(currentDisk.rawContent));
    if (diskText && !diskText.equals(initial.knownFileText)) {
      if (getStateOfThisLoad()) {
        context.onConflictDetected(diskText, Date.now(), currentDisk.readOnly);
      }
      const afterConflict = getStateOfThisLoad();
      return {
        uri: context.uri,
        loadId: afterConflict?.loadId ?? initial.loadId,
        rev: afterConflict?.rev ?? initial.rev,
        saved: false,
        conflict: true,
        error: "File changed on disk since last load or save.",
      };
    }
  }

  const recordSaved = (): SaveBufferResult => {
    const latestAfterWrite = getStateOfThisLoad();
    const updatedState = latestAfterWrite && markDocumentSavedAt(latestAfterWrite, writtenText);
    if (updatedState) {
      context.onSavedState(updatedState);
    }
    return {
      uri: context.uri,
      loadId: initial.loadId,
      rev: updatedState?.rev ?? savedRev,
      saved: true,
      conflict: false,
    };
  };
  return yield* writeDiskFileAtomic(
    context.filePath,
    writtenText.toString(),
    { lineEnding, hasBom },
    context.diskFiles,
  ).pipe(Effect.map(recordSaved), Effect.uninterruptible);
});
