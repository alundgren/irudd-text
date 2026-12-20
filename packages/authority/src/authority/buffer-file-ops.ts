import crypto from "node:crypto";
import {
  applyDiskUpdate,
  createDocumentState,
  markDocumentSavedAt,
  type DocumentState,
  type DocumentUri,
} from "@irudd-text/core";
import {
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
  readonly diskFile: DiskFileRead;
  readonly recoveredFromStore: boolean;
}> {
  const diskFile = await readDiskFile(filePath, diskFiles);
  const recovered = store.getRecoveryBuffer(uri);
  const loadId = crypto.randomUUID();
  let state: DocumentState;
  let recoveredFromStore = false;

  if (recovered && recovered.dirty && !diskFile.readOnly) {
    recoveredFromStore = true;
    state = createDocumentState({
      uri,
      loadId,
      content: recovered.content,
      lineEnding: recovered.lineEnding,
      hasBom: recovered.hasBom,
      dirty: true,
      lastSavedContent: recovered.lastSavedContent,
      initialRev: recovered.rev,
    });
    state = applyDiskUpdate(state, diskFile.rawContent, Date.now(), {
      hasBom: diskFile.hasBom,
    }).state;
  } else {
    state = createDocumentState({
      uri,
      loadId,
      content: diskFile.rawContent,
      readOnly: diskFile.readOnly,
      lineEnding: diskFile.lineEnding,
      hasBom: diskFile.hasBom,
      dirty: false,
    });
  }
  return { state, diskFile, recoveredFromStore };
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
  if (state.dirty) {
    store.saveRecoveryBuffer({
      uri: state.uri,
      content: state.text.toString(),
      lastSavedContent: state.lastSavedContent,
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

export interface SaveExecutionContext {
  readonly diskFiles: DiskFiles;
  readonly uri: DocumentUri;
  readonly filePath: string;
  readonly force: boolean;
  readonly getLatestState: () => DocumentState | undefined;
  readonly getPreferredSaveEnding: () => "lf" | "crlf" | undefined;
  readonly onConflictDetected: (diskContent: string, detectedAtMs: number) => void;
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
  const writtenContent = initial.text.toString();
  const savedRev = initial.rev;
  const lineEnding = initial.lineEnding;
  const hasBom = initial.hasBom;
  const preferredSaveLineEnding = context.getPreferredSaveEnding();
  const getStateOfThisLoad = (): DocumentState | undefined => {
    const latest = context.getLatestState();
    return latest?.loadId === initial.loadId ? latest : undefined;
  };

  if (!context.force) {
    const currentDisk = await tryReadDiskFile(context.diskFiles, context.filePath);
    if (currentDisk && currentDisk.content !== initial.lastSavedContent) {
      if (getStateOfThisLoad()) {
        context.onConflictDetected(currentDisk.content, Date.now());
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
    writtenContent,
    { lineEnding, preferredSaveLineEnding, hasBom },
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
  const updatedState = markDocumentSavedAt(latestAfterWrite, writtenContent, savedRev);
  context.onSavedState(updatedState);
  return {
    uri: context.uri,
    loadId: updatedState.loadId,
    rev: updatedState.rev,
    saved: true,
    conflict: false,
  };
}
