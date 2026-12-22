import crypto from "node:crypto";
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
import {
  isMissingFileError,
  readDiskFile,
  writeDiskFileAtomic,
  type DiskFileRead,
  type DiskFiles,
} from "../fs/file-io.ts";
import type { RecoveryStore } from "../persistence/recovery-store.ts";
import type { SaveBufferResult } from "./authority-types.ts";

export async function loadInitialFileState(
  store: RecoveryStore,
  diskFiles: DiskFiles,
  uri: DocumentUri,
  filePath: string,
): Promise<{
  readonly state: DocumentState;
  readonly recoveredFromStore: boolean;
}> {
  const diskRead = await readDiskFile(filePath, diskFiles).then(
    (file) => ({ file }),
    (error: unknown) => ({ error }),
  );
  const recovered = store.getRecoveryBuffer(uri);
  const loadId = crypto.randomUUID();

  if (recovered?.dirty && ("file" in diskRead || isMissingFileError(diskRead.error))) {
    const recoveredState = createDocumentState({
      uri,
      loadId,
      content: recovered.content,
      lineEnding: recovered.lineEnding,
      hasBom: recovered.hasBom,
      knownFileText: "file" in diskRead ? recovered.knownFileText : "",
      initialRev: recovered.rev,
    });
    const state =
      "file" in diskRead
        ? applyDiskUpdate(recoveredState, diskRead.file.rawContent, Date.now(), {
            hasBom: diskRead.file.hasBom,
            readOnly: diskRead.file.readOnly,
          }).state
        : recoveredState;
    return { state, recoveredFromStore: true };
  }
  if ("error" in diskRead) {
    throw diskRead.error;
  }
  const state = createDocumentState({
    uri,
    loadId,
    content: diskRead.file.rawContent,
    readOnly: diskRead.file.readOnly,
    lineEnding: diskRead.file.preferredSaveLineEnding,
    hasBom: diskRead.file.hasBom,
  });
  return { state, recoveredFromStore: false };
}

export async function tryReadDiskFile(
  diskFiles: DiskFiles,
  filePath: string,
): Promise<DiskFileRead | undefined> {
  try {
    return await readDiskFile(filePath, diskFiles);
  } catch {
    return undefined;
  }
}

export function persistDocumentRecovery(store: RecoveryStore, state: DocumentState): void {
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
}

export function persistCommitForRecovery(
  store: RecoveryStore,
  previous: DocumentState | undefined,
  state: DocumentState,
  commit: RevisionCommit,
): void {
  const onlyTextChanged =
    previous !== undefined &&
    previous.knownFileText === state.knownFileText &&
    previous.lineEnding === state.lineEnding &&
    previous.hasBom === state.hasBom;
  if (
    onlyTextChanged &&
    isDirty(state) &&
    store.appendRecoveryEdit(state.uri, commit.rev, commit.changes)
  ) {
    return;
  }
  persistDocumentRecovery(store, state);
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

export async function executeSafeBufferSave(
  context: SaveExecutionContext,
): Promise<SaveBufferResult> {
  const initial = context.getLatestState();
  if (!initial) {
    throw new Error(`Buffer is not open: ${context.uri}`);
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
    const currentDisk = await tryReadDiskFile(context.diskFiles, context.filePath);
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

  await writeDiskFileAtomic(
    context.filePath,
    writtenText.toString(),
    { lineEnding, hasBom },
    context.diskFiles,
  );

  const latestAfterWrite = getStateOfThisLoad();
  if (!latestAfterWrite) {
    return {
      uri: context.uri,
      loadId: initial.loadId,
      rev: savedRev,
      saved: true,
      conflict: false,
    };
  }
  const updatedState = markDocumentSavedAt(latestAfterWrite, writtenText);
  context.onSavedState(updatedState);
  return {
    uri: context.uri,
    loadId: updatedState.loadId,
    rev: updatedState.rev,
    saved: true,
    conflict: false,
  };
}
