import * as Schema from "effect/Schema";
import type { ActorId } from "@irudd-text/core";
import type { AuthorityService } from "../authority/authority-service.ts";
import {
  AgentPresenceSchema,
  AnswerFromAgentSchema,
  DocumentUriSchema,
  NewQuestionSchema,
  NewSceneSchema,
  QuestionForAgentSchema,
  QuestionSchema,
  SceneSchema,
  ArrangementSchema,
  WindowSettingsSchema,
} from "../desk/desk-schemas.ts";
import {
  WindowActionSchema,
  WindowOutcomeSchema,
  WindowPictureOptionsSchema,
} from "../window/window-actions.ts";

export interface AuthorityCall<Params, Result> {
  readonly params: Schema.Decoder<Params>;
  readonly result: Schema.Decoder<Result>;
  readonly safeToRepeat?: boolean;
  readonly run: (
    authority: AuthorityService,
    params: Params,
    actorId: ActorId,
    signal?: AbortSignal,
  ) => Result | Promise<Result>;
}

function defineCall<Params, Result>(
  call: AuthorityCall<Params, Result>,
): AuthorityCall<Params, Result> {
  return call;
}

const MAX_SAVED_EXPANDED_PATHS = 5_000;

const SelectionRangeSchema = Schema.Struct({
  anchor: Schema.Number,
  head: Schema.Number,
});

const TextLineSchema = Schema.Struct({
  number: Schema.Number,
  text: Schema.String,
});

export const ViewportSnapshotSchema = Schema.Struct({
  uri: DocumentUriSchema,
  rev: Schema.Number,
  firstVisibleLine: Schema.Number,
  lastVisibleLine: Schema.Number,
  cursorLine: Schema.Number,
  cursorColumn: Schema.Number,
  selection: SelectionRangeSchema,
  visibleLines: Schema.Array(TextLineSchema),
});

export const FolderRecordSchema = Schema.Struct({
  folderId: Schema.String,
  rootUri: DocumentUriSchema,
  rootPath: Schema.String,
  openedAtMs: Schema.Number,
});

export const DirectoryEntrySchema = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  uri: DocumentUriSchema,
  kind: Schema.Literals(["directory", "file", "other"]),
  isSymlink: Schema.Boolean,
});

export const ReadDirectoryResultSchema = Schema.Struct({
  path: Schema.String,
  uri: DocumentUriSchema,
  entries: Schema.Array(DirectoryEntrySchema),
  totalEntries: Schema.Number,
  truncated: Schema.Boolean,
  nextCursor: Schema.optionalKey(Schema.String),
});

export const EntryOnDiskSchema = Schema.Struct({
  path: Schema.String,
  uri: DocumentUriSchema,
});

const NewEntryParamsSchema = Schema.Struct({ folderPath: Schema.String, name: Schema.String });

export const FolderFilesSchema = Schema.Struct({
  paths: Schema.Array(Schema.String),
  truncated: Schema.Boolean,
});

export const OpenBufferSummarySchema = Schema.Struct({
  uri: DocumentUriSchema,
  loadId: Schema.String,
  rev: Schema.Number,
  lineCount: Schema.Number,
  dirty: Schema.Boolean,
  readOnly: Schema.Boolean,
  hasDiskConflict: Schema.Boolean,
});

const BufferSnapshotSchema = Schema.Struct({
  summary: OpenBufferSummarySchema,
  content: Schema.String,
  selection: SelectionRangeSchema,
  diskConflictContent: Schema.optional(Schema.String),
});

export const OpenFileResultSchema = Schema.Struct({
  ...OpenBufferSummarySchema.fields,
  recoveredFromStore: Schema.Boolean,
  selection: SelectionRangeSchema,
  snapshot: Schema.optional(BufferSnapshotSchema),
});

export const BufferReadResultSchema = Schema.Struct({
  uri: DocumentUriSchema,
  loadId: Schema.String,
  rev: Schema.Number,
  dirty: Schema.Boolean,
  readOnly: Schema.Boolean,
  hasDiskConflict: Schema.Boolean,
  totalLines: Schema.Number,
  startLine: Schema.Number,
  endLine: Schema.Number,
  truncated: Schema.Boolean,
  lines: Schema.Array(TextLineSchema),
});

const BufferEditOutcomeSchema = Schema.Struct({
  applied: Schema.Boolean,
  conflict: Schema.Boolean,
  reloaded: Schema.optional(Schema.Boolean),
  rebased: Schema.Boolean,
  loadId: Schema.optional(Schema.String),
  rev: Schema.Number,
  dirty: Schema.Boolean,
  error: Schema.optional(Schema.String),
  conflictRegion: Schema.optional(
    Schema.Struct({
      startLine: Schema.Number,
      endLine: Schema.Number,
      currentText: Schema.String,
      truncated: Schema.optional(Schema.Boolean),
    }),
  ),
});

const SaveBufferResultSchema = Schema.Struct({
  uri: DocumentUriSchema,
  loadId: Schema.String,
  rev: Schema.Number,
  saved: Schema.Boolean,
  conflict: Schema.Boolean,
  error: Schema.optional(Schema.String),
});

export const RecoveryStatusSchema = Schema.Struct({
  isProtected: Schema.Boolean,
  wasDamaged: Schema.Boolean,
  damagedCopyPath: Schema.optional(Schema.String),
  problem: Schema.optional(Schema.String),
});

const EditorStateSnapshotSchema = Schema.Struct({
  folders: Schema.Array(FolderRecordSchema),
  buffers: Schema.Array(OpenBufferSummarySchema),
  activeUri: Schema.optional(DocumentUriSchema),
  activeSnapshot: Schema.optional(BufferSnapshotSchema),
  windowAttached: Schema.Boolean,
  viewport: Schema.optional(ViewportSnapshotSchema),
  arrangement: Schema.optional(ArrangementSchema),
  recovery: Schema.optional(RecoveryStatusSchema),
});

const DeskStateSchema = Schema.Struct({
  settings: Schema.NullOr(WindowSettingsSchema),
  folder: Schema.NullOr(FolderRecordSchema),
  recentFolders: Schema.Array(FolderRecordSchema),
  arrangement: Schema.NullOr(ArrangementSchema),
  questions: Schema.Array(QuestionSchema),
  scenes: Schema.Array(SceneSchema),
  presence: AgentPresenceSchema,
});

const QuestionParamsSchema = Schema.Struct({ questionId: Schema.String });

const StructuredBufferEditSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("replace"),
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("match"),
    oldText: Schema.String,
    newText: Schema.String,
    occurrence: Schema.optional(Schema.Number),
  }),
]);

export const UnsavedWorkSchema = Schema.Struct({
  uri: DocumentUriSchema,
  unsavedSinceMs: Schema.Number,
  isOpen: Schema.Boolean,
});

const FolderSearchParamsSchema = Schema.Struct({
  path: Schema.String,
  query: Schema.String,
  regex: Schema.optional(Schema.Boolean),
  caseSensitive: Schema.optional(Schema.Boolean),
  limit: Schema.optional(Schema.Number),
});

export const FolderSearchResultSchema = Schema.Struct({
  matches: Schema.Array(
    Schema.Struct({
      uri: DocumentUriSchema,
      line: Schema.Number,
      column: Schema.Number,
      text: Schema.String,
    }),
  ),
  truncated: Schema.Boolean,
});

const BufferParamsSchema = Schema.Struct({ uri: DocumentUriSchema });

export type PersistedFolderRecord = typeof FolderRecordSchema.Type;
export type FolderFiles = typeof FolderFilesSchema.Type;
export type DirectoryEntry = typeof DirectoryEntrySchema.Type;
export type ReadDirectoryResult = typeof ReadDirectoryResultSchema.Type;
export type OpenBufferSummary = typeof OpenBufferSummarySchema.Type;
export type OpenFileResult = typeof OpenFileResultSchema.Type;
export type BufferSnapshot = typeof BufferSnapshotSchema.Type;
export type BufferReadResult = typeof BufferReadResultSchema.Type;
export type BufferEditOutcome = typeof BufferEditOutcomeSchema.Type;
export type SaveBufferResult = typeof SaveBufferResultSchema.Type;
export type EditorStateSnapshot = typeof EditorStateSnapshotSchema.Type;
export type RecoveryStatus = typeof RecoveryStatusSchema.Type;
export type UnsavedWork = typeof UnsavedWorkSchema.Type;
export type FolderSearchParams = typeof FolderSearchParamsSchema.Type;
export type FolderSearchResult = typeof FolderSearchResultSchema.Type;
export type FolderSearchMatch = FolderSearchResult["matches"][number];
export type StructuredBufferEdit = typeof StructuredBufferEditSchema.Type;

const AUTHORITY_CALLS = {
  openFolder: defineCall({
    params: Schema.Struct({ path: Schema.String }),
    result: FolderRecordSchema,
    run: ({ folders }, { path }) => folders.open(path),
  }),
  readDirectory: defineCall({
    params: Schema.Struct({
      path: Schema.String,
      limit: Schema.optional(Schema.Number),
      cursor: Schema.optional(Schema.String),
    }),
    result: ReadDirectoryResultSchema,
    safeToRepeat: true,
    run: ({ folders }, { path, ...options }, _actorId, signal) =>
      folders.readDirectory(path, options, signal),
  }),
  createFile: defineCall({
    params: NewEntryParamsSchema,
    result: OpenFileResultSchema,
    run: (authority, { folderPath, name }, actorId) =>
      authority.createFile(folderPath, name, actorId),
  }),
  createFolder: defineCall({
    params: NewEntryParamsSchema,
    result: EntryOnDiskSchema,
    run: (authority, { folderPath, name }) => authority.createFolder(folderPath, name),
  }),
  renameEntry: defineCall({
    params: Schema.Struct({ path: Schema.String, name: Schema.String }),
    result: EntryOnDiskSchema,
    run: (authority, { path, name }) => authority.renameEntry(path, name),
  }),
  deleteEntry: defineCall({
    params: Schema.Struct({ path: Schema.String }),
    result: Schema.Void,
    run: (authority, { path }) => authority.deleteEntry(path),
  }),
  showInFileList: defineCall({
    params: Schema.Struct({ path: Schema.String, isOpen: Schema.optional(Schema.Boolean) }),
    result: Schema.Void,
    run: (authority, { path, isOpen }) => authority.showInFileList(path, isOpen),
  }),
  actInWindow: defineCall({
    params: WindowActionSchema,
    result: Schema.Void,
    run: ({ window }, action) => window.act(action),
  }),
  takeWindowPicture: defineCall({
    params: WindowPictureOptionsSchema,
    result: Schema.String,
    run: ({ window }, params) => window.takePicture(params),
  }),
  windowAnswered: defineCall({
    params: Schema.Struct({ requestId: Schema.String, outcome: WindowOutcomeSchema }),
    result: Schema.Void,
    run: ({ window }, { requestId, outcome }) => window.answered(requestId, outcome),
  }),
  listFolderFiles: defineCall({
    params: Schema.Struct({ path: Schema.String, limit: Schema.optional(Schema.Number) }),
    result: FolderFilesSchema,
    safeToRepeat: true,
    run: ({ folders }, { path, limit }) => folders.listFolderFiles(path, limit),
  }),
  getExpandedPaths: defineCall({
    params: Schema.Struct({ folderId: Schema.String }),
    result: Schema.Array(Schema.String),
    safeToRepeat: true,
    run: ({ folders }, { folderId }) => folders.getExpandedPaths(folderId),
  }),
  saveExpandedPaths: defineCall({
    params: Schema.Struct({
      folderId: Schema.String,
      expandedPaths: Schema.Array(Schema.String).check(
        Schema.isMaxLength(MAX_SAVED_EXPANDED_PATHS),
      ),
    }),
    result: Schema.Void,
    run: ({ folders }, { folderId, expandedPaths }) =>
      folders.saveExpandedPaths(folderId, expandedPaths),
  }),
  watchDirectory: defineCall({
    params: Schema.Struct({
      path: Schema.String,
      rootPath: Schema.optional(Schema.String),
    }),
    result: Schema.Struct({ path: Schema.String }),
    safeToRepeat: true,
    run: ({ folders }, { path, rootPath }) => folders.watchDirectory(path, rootPath),
  }),
  unwatchDirectory: defineCall({
    params: Schema.Struct({ path: Schema.String }),
    result: Schema.Void,
    safeToRepeat: true,
    run: ({ folders }, { path }) => folders.unwatchDirectory(path),
  }),
  searchFolder: defineCall({
    params: FolderSearchParamsSchema,
    result: FolderSearchResultSchema,
    safeToRepeat: true,
    run: (authority, params) => authority.searchFolder(params),
  }),
  openFile: defineCall({
    params: Schema.Struct({
      path: Schema.String,
      line: Schema.optional(Schema.Number),
      column: Schema.optional(Schema.Number),
      activate: Schema.optional(Schema.Boolean),
      includeSnapshot: Schema.optional(Schema.Boolean),
    }),
    result: OpenFileResultSchema,
    run: (authority, { path, ...options }, actorId) => authority.openFileAs(actorId, path, options),
  }),
  createUntitled: defineCall({
    params: Schema.Struct({ content: Schema.optional(Schema.String) }),
    result: OpenFileResultSchema,
    run: (authority, { content }) => authority.createUntitled(content),
  }),
  closeBuffer: defineCall({
    params: BufferParamsSchema,
    result: Schema.Void,
    run: (authority, { uri }) => authority.closeBuffer(uri),
  }),
  leaveBuffer: defineCall({
    params: BufferParamsSchema,
    result: Schema.Void,
    run: (authority, { uri }) => authority.leaveBuffer(uri),
  }),
  saveUntitledAs: defineCall({
    params: Schema.Struct({
      uri: DocumentUriSchema,
      path: Schema.String,
      mayReplace: Schema.optional(Schema.Boolean),
    }),
    result: OpenFileResultSchema,
    run: (authority, { uri, path, mayReplace }) =>
      authority.saveUntitledAs(uri, path, { mayReplace }),
  }),
  listUnsavedWork: defineCall({
    params: Schema.Struct({}),
    result: Schema.Array(UnsavedWorkSchema),
    safeToRepeat: true,
    run: (authority) => authority.listUnsavedWork(),
  }),
  discardUnsavedWork: defineCall({
    params: BufferParamsSchema,
    result: Schema.Void,
    run: (authority, { uri }) => authority.discardUnsavedWork(uri),
  }),
  getBufferSnapshot: defineCall({
    params: BufferParamsSchema,
    result: Schema.NullOr(BufferSnapshotSchema),
    safeToRepeat: true,
    run: (authority, { uri }) => authority.getBufferSnapshot(uri) ?? null,
  }),
  readBuffer: defineCall({
    params: Schema.Struct({
      uri: DocumentUriSchema,
      startLine: Schema.optional(Schema.Number),
      endLine: Schema.optional(Schema.Number),
      maxBytes: Schema.optional(Schema.Number),
    }),
    result: BufferReadResultSchema,
    safeToRepeat: true,
    run: (authority, params) => authority.readBuffer(params),
  }),
  editBuffer: defineCall({
    params: Schema.Struct({
      uri: DocumentUriSchema,
      loadId: Schema.String,
      baseRev: Schema.Number,
      edits: Schema.Array(StructuredBufferEditSchema),
    }),
    result: BufferEditOutcomeSchema,
    run: (authority, params, actorId) => authority.editBuffer({ ...params, actorId }),
  }),
  applyRawChanges: defineCall({
    params: Schema.Struct({
      uri: DocumentUriSchema,
      baseRev: Schema.Number,
      changes: Schema.Array(
        Schema.Struct({ from: Schema.Number, to: Schema.Number, insert: Schema.String }),
      ),
      clientEditId: Schema.optional(Schema.String),
      selectionAfter: Schema.optional(SelectionRangeSchema),
      groupable: Schema.optional(Schema.Boolean),
    }),
    result: BufferEditOutcomeSchema,
    run: (authority, params, actorId) => authority.applyRawChanges({ ...params, actorId }),
  }),
  saveBuffer: defineCall({
    params: Schema.Struct({ uri: DocumentUriSchema, force: Schema.optional(Schema.Boolean) }),
    result: SaveBufferResultSchema,
    run: (authority, { uri, force }) => authority.saveBuffer(uri, { force }),
  }),
  undo: defineCall({
    params: BufferParamsSchema,
    result: BufferEditOutcomeSchema,
    run: (authority, { uri }, actorId) => authority.undo(uri, actorId),
  }),
  redo: defineCall({
    params: BufferParamsSchema,
    result: BufferEditOutcomeSchema,
    run: (authority, { uri }, actorId) => authority.redo(uri, actorId),
  }),
  resolveDiskConflict: defineCall({
    params: Schema.Struct({
      uri: DocumentUriSchema,
      resolution: Schema.Literals(["keep_buffer", "reload_disk"]),
    }),
    result: OpenBufferSummarySchema,
    run: (authority, { uri, resolution }) => authority.resolveDiskConflict(uri, resolution),
  }),
  updateSelection: defineCall({
    params: Schema.Struct({ uri: DocumentUriSchema, selection: SelectionRangeSchema }),
    result: Schema.Void,
    run: (authority, { uri, selection }, actorId) =>
      authority.updateSelection(uri, actorId, selection),
  }),
  updateViewport: defineCall({
    params: ViewportSnapshotSchema,
    result: Schema.Void,
    run: (authority, snapshot) => authority.updateViewport(snapshot),
  }),
  getEditorState: defineCall({
    params: Schema.Struct({
      includeActiveSnapshot: Schema.optional(Schema.Boolean),
    }),
    result: EditorStateSnapshotSchema,
    safeToRepeat: true,
    run: (authority, { includeActiveSnapshot }) =>
      authority.getEditorState({ includeActiveSnapshot }),
  }),
  loadDesk: defineCall({
    params: Schema.Struct({}),
    result: DeskStateSchema,
    safeToRepeat: true,
    run: ({ desk }) => desk.load(),
  }),
  loadArrangement: defineCall({
    params: Schema.Struct({ folderId: Schema.NullOr(Schema.String) }),
    result: Schema.NullOr(ArrangementSchema),
    safeToRepeat: true,
    run: ({ desk }, { folderId }) => desk.loadArrangement(folderId),
  }),
  saveArrangement: defineCall({
    params: ArrangementSchema,
    result: Schema.Void,
    run: ({ desk }, arrangement) => desk.saveArrangement(arrangement),
  }),
  saveSettings: defineCall({
    params: WindowSettingsSchema,
    result: Schema.Void,
    run: ({ desk }, settings) => desk.saveSettings(settings),
  }),
  askQuestion: defineCall({
    params: NewQuestionSchema,
    result: QuestionSchema,
    run: ({ desk }, question) => desk.askQuestion(question),
  }),
  askAgain: defineCall({
    params: Schema.Struct({ questionId: Schema.String, agentId: Schema.String }),
    result: Schema.Void,
    run: ({ desk }, { questionId, agentId }) => desk.askAgain(questionId, agentId),
  }),
  wipeQuestion: defineCall({
    params: QuestionParamsSchema,
    result: Schema.Void,
    run: ({ desk }, { questionId }) => desk.wipeQuestion(questionId),
  }),
  wipeMarks: defineCall({
    params: Schema.Struct({ questionId: Schema.String, markIds: Schema.Array(Schema.String) }),
    result: Schema.Void,
    run: ({ desk }, { questionId, markIds }) => desk.wipeMarks(questionId, markIds),
  }),
  wipeAnswer: defineCall({
    params: Schema.Struct({ questionId: Schema.String, answerId: Schema.String }),
    result: Schema.Void,
    run: ({ desk }, { questionId, answerId }) => desk.wipeAnswer(questionId, answerId),
  }),
  removeScene: defineCall({
    params: Schema.Struct({ sceneId: Schema.String }),
    result: Schema.Void,
    run: ({ desk }, { sceneId }) => desk.removeScene(sceneId),
  }),
  introduceAgent: defineCall({
    params: Schema.Struct({ name: Schema.String }),
    result: Schema.Void,
    run: ({ desk }, { name }, actorId) => desk.agentIntroduced(actorId, name),
  }),
  inviteAgent: defineCall({
    params: Schema.Struct({ agentId: Schema.String }),
    result: Schema.Void,
    run: ({ desk }, { agentId }) => desk.inviteAgent(agentId),
  }),
  readQuestion: defineCall({
    params: Schema.Struct({ questionId: Schema.optional(Schema.String) }),
    result: Schema.NullOr(QuestionForAgentSchema),
    run: ({ desk }, { questionId }, actorId) => desk.readQuestion(actorId, questionId),
  }),
  answerQuestion: defineCall({
    params: Schema.Struct({
      questionId: Schema.String,
      answers: Schema.Array(AnswerFromAgentSchema),
      isDone: Schema.Boolean,
    }),
    result: Schema.Void,
    run: ({ desk }, { questionId, answers, isDone }, actorId) =>
      desk.answerQuestion(actorId, questionId, answers, isDone),
  }),
  showScene: defineCall({
    params: NewSceneSchema,
    result: Schema.String,
    run: ({ desk }, scene, actorId) => desk.showScene(actorId, scene),
  }),
};

export type AuthorityMethod = keyof typeof AUTHORITY_CALLS;

type CallPayloads = {
  readonly [Method in AuthorityMethod]: (typeof AUTHORITY_CALLS)[Method] extends AuthorityCall<
    infer Params,
    infer Result
  >
    ? { readonly params: Params; readonly result: Result }
    : never;
};

export type AuthorityParams<Method extends AuthorityMethod> = CallPayloads[Method]["params"];
export type AuthorityResult<Method extends AuthorityMethod> = CallPayloads[Method]["result"];

export type AuthorityCalls = {
  readonly [Method in AuthorityMethod]: (
    params: AuthorityParams<Method>,
  ) => Promise<AuthorityResult<Method>>;
};

export const AUTHORITY_API: {
  readonly [Method in AuthorityMethod]: AuthorityCall<
    AuthorityParams<Method>,
    AuthorityResult<Method>
  >;
} = AUTHORITY_CALLS;

export function isAuthorityMethod(method: string): method is AuthorityMethod {
  return Object.hasOwn(AUTHORITY_API, method);
}
