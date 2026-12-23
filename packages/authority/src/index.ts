export {
  AuthorityService,
  type AuthorityEvent,
  type AuthorityOptions,
  type BufferEditOutcome,
  type EditorStateSnapshot,
  type OpenBufferSummary,
  type OpenFileResult,
  type SaveBufferResult,
} from "./authority/authority-service.ts";
export { AuthorityError, AuthorityErrorCodeSchema, toFileError } from "./authority-error.ts";
export { formatBufferRead } from "./authority/buffer-read.ts";
export {
  translateStructuredEdits,
  type EditTranslationResult,
} from "./authority/edit-translation.ts";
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
export { inspectFolder, listFolderFiles, type InspectedFolder } from "./fs/folder-discovery.ts";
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
  FolderRecordSchema,
  FolderSearchResultSchema,
  OpenBufferSummarySchema,
  OpenFileResultSchema,
  ViewportSnapshotSchema,
  type AuthorityCalls,
  type AuthorityParams,
  type BufferReadResult,
  type BufferSnapshot,
  type FolderSearchResult,
  type PersistedFolderRecord,
  type StructuredBufferEdit,
  type UnsavedWork,
} from "./ipc/authority-api.ts";
export { IPC_PROTOCOL_VERSION } from "./ipc/protocol.ts";
export {
  AuthorityIpcClient,
  AuthorityUnavailableError,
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
  NewSceneSchema,
  QuestionForAgentSchema,
  StripSchema,
  type AgentPresence,
  type Anchor,
  type Answer,
  type FileOfferedByAgent,
  type Mark,
  type NewQuestion,
  type Place,
  type Point,
  type Question,
  type Scene,
  type NamedWidth,
  type SheetView,
  type SheetWidth,
  type Strip,
  type WindowSettings,
} from "./desk/desk-schemas.ts";
export { RecoveryStore, type PersistedRecoveryBuffer } from "./persistence/recovery-store.ts";
export { StateDatabase } from "./persistence/state-database.ts";
