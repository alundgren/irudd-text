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
export { waitForMacFolderPermission } from "./fs/folder-permission.ts";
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
  BufferReadResultSchema,
  DirectoryEntrySchema,
  EntryOnDiskSchema,
  FolderFilesSchema,
  FolderRecordSchema,
  FolderSearchResultSchema,
  OpenBufferSummarySchema,
  OpenFileResultSchema,
  ReadDirectoryResultSchema,
  RecoveryStatusSchema,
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
  type RecoveryStatus,
  type StructuredBufferEdit,
  type UnsavedWork,
} from "./ipc/authority-api.ts";
export {
  HostChannel,
  isMessageToHost,
  type AuthorityMessagePort,
  type HostChannelHandlers,
  type HostPort,
  type MessageFromHost,
  type MessageToHost,
} from "./ipc/host-channel.ts";
export {
  attachRendererPortSession,
  createRendererAttachments,
  type AttachRendererPortOptions,
  type RendererAttachments,
  type RendererPortSession,
} from "./ipc/port-server.ts";
export { isT3Chat, type T3Chat } from "./chats/t3-chat.ts";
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
  QuestionForAgentSchema,
  QuestionSchema,
  ArrangementSchema,
  WindowSettingsSchema,
  type AgentPlace,
  type AgentPresence,
  type KnownAgent,
  type Anchor,
  type Answer,
  type Mark,
  type NewQuestion,
  type Place,
  type Point,
  type Question,
  type SheetView,
  type SavedArrangement,
  type WindowSettings,
} from "./desk/desk-schemas.ts";
export {
  DEFAULT_PICTURE_MAX_WIDTH,
  MAX_PICTURE_MAX_WIDTH,
  MIN_PICTURE_MAX_WIDTH,
  PictureMaxWidthSchema,
  PictureRegionSchema,
  WindowActionSchema,
  WindowPictureOptionsSchema,
  type DrawerPage,
  type FinderPage,
  type PictureRegion,
  type PlaceInFileList,
  type WindowAction,
  type WindowOutcome,
  type WindowPictureOptions,
  type WindowRequest,
} from "./window/window-actions.ts";
export { RecoveryStore, type PersistedRecoveryBuffer } from "./persistence/recovery-store.ts";
export { NewerDatabaseVersionError, StateDatabase } from "./persistence/state-database.ts";
