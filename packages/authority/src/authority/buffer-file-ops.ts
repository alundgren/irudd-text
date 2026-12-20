import crypto from "node:crypto";
import {
  applyDiskUpdate,
  createDocumentState,
  isDirty,
  markDocumentSavedAt,
  type DocumentState,
  type DocumentUri,
  type SaveLineEnding,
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

  if (recovered && !diskFile.readOnly) {
    recoveredFromStore = true;
    state = createDocumentState({
      uri,
      loadId,
      content: recovered.content,
      lineEnding: recovered.lineEnding ?? diskFile.lineEnding,
      hasBom: recovered.hasBom,
      knownFileText: recovered.knownFileText,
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
  if (isDirty(state)) {
    store.saveRecoveryBuffer({
      uri: state.uri,
      content: state.text.toString(),
      knownFileText: state.knownFileText,
      lineEnding: state.lineEnding,
      hasBom: state.hasBom,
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
  readonly onFileRead: (latest: DocumentState, diskFile: DiskFileRead) => DocumentState;
  readonly onSavedState: (updatedState: DocumentState) => void;
}

const FILE_CHANGED_ERROR = "File changed on disk since last load or save.";
const FILE_NOT_TEXT_ERROR =
  "The file on disk can no longer be read as text, so it was not overwritten.";

type SavePlan =
  | {
      readonly kind: "refuse";
      readonly state: DocumentState;
      readonly conflict: boolean;
      readonly error: string;
    }
  | { readonly kind: "nothing to write"; readonly state: DocumentState }
  | {
      readonly kind: "write";
      readonly text: string;
      readonly rev: number;
      readonly lineEnding: SaveLineEnding;
      readonly hasBom: boolean;
    };

function refuseSave(
  context: SaveExecutionContext,
  state: DocumentState,
  conflict: boolean,
  error: string,
): SaveBufferResult {
  return {
    uri: context.uri,
    loadId: state.loadId,
    rev: state.rev,
    saved: false,
    conflict,
    error,
  };
}

function planToWrite(text: DocumentState, fileFormat: DocumentState = text): SavePlan {
  return {
    kind: "write",
    text: text.text.toString(),
    rev: text.rev,
    lineEnding: fileFormat.lineEnding,
    hasBom: fileFormat.hasBom,
  };
}

async function planSaveAfterReadingFile(
  context: SaveExecutionContext,
  initial: DocumentState,
): Promise<SavePlan> {
  const currentDisk = await tryReadDiskFile(context.diskFiles, context.filePath);
  if (!currentDisk) {
    return planToWrite(initial);
  }
  if (currentDisk.readOnly) {
    return { kind: "refuse", state: initial, conflict: false, error: FILE_NOT_TEXT_ERROR };
  }
  const fileTextIsWhatTheEditorKnew = currentDisk.content === initial.knownFileText;
  const latest = context.getLatestState();
  const bufferIsStillOpen = latest?.loadId === initial.loadId;
  const afterRead = bufferIsStillOpen
    ? context.onFileRead(latest, currentDisk)
    : applyDiskUpdate(initial, currentDisk.rawContent, Date.now(), { hasBom: currentDisk.hasBom })
        .state;
  if (afterRead.diskConflict !== undefined) {
    return { kind: "refuse", state: afterRead, conflict: true, error: FILE_CHANGED_ERROR };
  }
  return fileTextIsWhatTheEditorKnew
    ? planToWrite(initial, afterRead)
    : { kind: "nothing to write", state: afterRead };
}

export async function executeSafeBufferSave(
  context: SaveExecutionContext,
): Promise<SaveBufferResult> {
  const initial = context.getLatestState();
  if (!initial) {
    throw new Error(`Buffer is not open: ${context.uri}`);
  }
  if (initial.readOnly) {
    return refuseSave(context, initial, false, `Buffer ${context.uri} is read-only.`);
  }
  if (initial.diskConflict !== undefined && !context.force) {
    return refuseSave(
      context,
      initial,
      true,
      "Buffer has an unresolved disk conflict; reload or pass force to overwrite.",
    );
  }

  const plan = context.force
    ? planToWrite(initial)
    : await planSaveAfterReadingFile(context, initial);
  if (plan.kind === "refuse") {
    return refuseSave(context, plan.state, plan.conflict, plan.error);
  }
  if (plan.kind === "nothing to write") {
    return {
      uri: context.uri,
      loadId: plan.state.loadId,
      rev: plan.state.rev,
      saved: true,
      conflict: false,
    };
  }

  await writeDiskFileAtomic(
    context.filePath,
    plan.text,
    { lineEnding: plan.lineEnding, hasBom: plan.hasBom },
    context.diskFiles,
  );

  const latestAfterWrite = context.getLatestState();
  if (latestAfterWrite?.loadId !== initial.loadId) {
    return {
      uri: context.uri,
      loadId: initial.loadId,
      rev: plan.rev,
      saved: true,
      conflict: false,
    };
  }
  const updatedState = markDocumentSavedAt(latestAfterWrite, plan.text);
  context.onSavedState(updatedState);
  return {
    uri: context.uri,
    loadId: updatedState.loadId,
    rev: updatedState.rev,
    saved: true,
    conflict: false,
  };
}
