export {
  AuthorityService,
  type AuthorityEvent,
  type AuthorityOptions,
  type BufferEditOutcome,
  type DirectoryEntry,
  type EditorStateSnapshot,
  type FolderFiles,
  type OpenBufferSummary,
  type OpenFileResult,
  type ReadDirectoryResult,
  type SaveBufferResult,
} from "./authority/authority-service.ts";
export { AuthorityError, AuthorityErrorCodeSchema, toFileError } from "./authority-error.ts";
export { formatBufferRead } from "./authority/buffer-read.ts";
export {
  translateStructuredEdits,
  type EditTranslationResult,
} from "./authority/edit-translation.ts";
export {
  DirectoryReader,
  inspectFolder,
  type DirectoryEntryKind,
  type InspectedFolder,
  type ReadDirectoryOptions,
} from "./fs/directory-reader.ts";
export { DirectoryWatcher } from "./fs/directory-watcher.ts";
export { DiskWatcher } from "./fs/disk-watcher.ts";
export {
  nodeDiskFiles,
  readDiskFile,
  serializeForDisk,
  writeDiskFileAtomic,
  type DiskFileRead,
  type DiskFiles,
  type WatchFile,
} from "./fs/file-io.ts";
export { type FolderSearchOptions } from "./fs/folder-search.ts";
export {
  canonicalizeFilePath,
  documentUriToFilePath,
  filePathToDocumentUri,
  isDocumentUri,
  normalizeTargetToFilePath,
} from "./fs/uri.ts";
export {
  clearStaleUnixSocket,
  ensureSocketDirectory,
  readEndpointCredentials,
  resolveDefaultStateDir,
  resolveLocalIpcEndpoint,
  verifyHandshakeSecret,
  writeEndpointCredentialsAtomic,
  type EndpointCredentials,
  type LocalIpcEndpoint,
} from "./ipc/endpoint.ts";
export {
  AUTHORITY_API,
  LONGEST_WAIT_MS,
  BufferReadResultSchema,
  DirectoryEntrySchema,
  EntryOnDiskSchema,
  FolderFilesSchema,
  FolderRecordSchema,
  FolderSearchResultSchema,
  OpenBufferSummarySchema,
  OpenFileResultSchema,
  ReadDirectoryResultSchema,
  UnsavedWorkSchema,
  ViewportSnapshotSchema,
  type AuthorityCalls,
  type AuthorityParams,
  type AuthorityResult,
  type BufferReadResult,
  type BufferSnapshot,
  type FolderSearchMatch,
  type FolderSearchParams,
  type FolderSearchResult,
  type PersistedFolderRecord,
  type StructuredBufferEdit,
  type UnsavedWork,
} from "./ipc/authority-api.ts";
export { isMessageToHost, type MessageFromHost, type MessageToHost } from "./ipc/host-channel.ts";
export { IPC_PROTOCOL_VERSION } from "./ipc/protocol.ts";
export {
  AuthorityIpcClient,
  AuthorityUnavailableError,
  type AuthorityCallOptions,
  type AuthorityClientOptions,
} from "./ipc/rpc-client.ts";
export {
  dispatchAuthorityMethod,
  startAuthorityIpcServer,
  type AuthorityIpcServer,
} from "./ipc/rpc-server.ts";
export {
  AnswerFromAgentSchema,
  DocumentUriSchema,
  MarkSchema,
  NewSceneSchema,
  QuestionForAgentSchema,
  QuestionSchema,
  SceneSchema,
  ArrangementSchema,
  WindowSettingsSchema,
  type AgentPresence,
  type Anchor,
  type Answer,
  type Mark,
  type NewQuestion,
  type Place,
  type Point,
  type Question,
  type Scene,
  type SheetView,
  type StashGesture,
  type SavedArrangement,
  type SavedWalk,
  type WindowSettings,
} from "./desk/desk-schemas.ts";
export {
  LooksAtWalkSchema,
  WindowActionSchema,
  type DrawerPage,
  type FinderPage,
  type LookAtStep,
  type LooksAtWalk,
  type PlaceInFileList,
  type WalkToLookAt,
  type WindowAction,
  type WindowOutcome,
  type WindowRequest,
} from "./window/window-actions.ts";
export { RecoveryStore, type PersistedRecoveryBuffer } from "./persistence/recovery-store.ts";
export { StateDatabase } from "./persistence/state-database.ts";
