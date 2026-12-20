import * as Schema from "effect/Schema";

export const IPC_PROTOCOL_VERSION = 1;

export const HelloFrameSchema = Schema.Struct({
  kind: Schema.Literal("hello"),
  protocolVersion: Schema.Number,
  secret: Schema.String,
  clientName: Schema.String,
  role: Schema.Literals(["agent", "renderer"]),
  subscribeEvents: Schema.optionalKey(Schema.Boolean),
});

export const RequestFrameSchema = Schema.Struct({
  kind: Schema.Literal("request"),
  id: Schema.String,
  method: Schema.String,
  params: Schema.Unknown,
});

export const OpenFolderParamsSchema = Schema.Struct({
  path: Schema.String,
});

export const ListFolderFilesParamsSchema = Schema.Struct({
  path: Schema.String,
  limit: Schema.optionalKey(Schema.Number),
});

export const OpenFileParamsSchema = Schema.Struct({
  path: Schema.String,
  line: Schema.optionalKey(Schema.Number),
  column: Schema.optionalKey(Schema.Number),
  activate: Schema.optionalKey(Schema.Boolean),
});

export const CreateUntitledParamsSchema = Schema.Struct({
  content: Schema.optionalKey(Schema.String),
});

export const ReadBufferParamsSchema = Schema.Struct({
  uri: Schema.String,
  startLine: Schema.optionalKey(Schema.Number),
  endLine: Schema.optionalKey(Schema.Number),
  maxBytes: Schema.optionalKey(Schema.Number),
});

export const GetBufferSnapshotParamsSchema = Schema.Struct({
  uri: Schema.String,
});

export const LineEditSchema = Schema.Struct({
  kind: Schema.Literal("lines"),
  startLine: Schema.Number,
  endLine: Schema.Number,
  text: Schema.String,
});

export const MatchEditSchema = Schema.Struct({
  kind: Schema.Literal("match"),
  oldText: Schema.String,
  newText: Schema.String,
  occurrence: Schema.optionalKey(Schema.Number),
});

export const EditBufferParamsSchema = Schema.Struct({
  uri: Schema.String,
  loadId: Schema.String,
  baseRev: Schema.Number,
  edits: Schema.Array(Schema.Union([LineEditSchema, MatchEditSchema])),
});

export const RawTextChangeSchema = Schema.Struct({
  from: Schema.Number,
  to: Schema.Number,
  insert: Schema.String,
});

export const SelectionRangeSchema = Schema.Struct({
  anchor: Schema.Number,
  head: Schema.Number,
});

export const ApplyRawChangesParamsSchema = Schema.Struct({
  uri: Schema.String,
  baseRev: Schema.Number,
  changes: Schema.Array(RawTextChangeSchema),
  clientEditId: Schema.optionalKey(Schema.String),
  selectionAfter: Schema.optionalKey(SelectionRangeSchema),
  groupable: Schema.optionalKey(Schema.Boolean),
});

export const SaveBufferParamsSchema = Schema.Struct({
  uri: Schema.String,
  force: Schema.optionalKey(Schema.Boolean),
});

export const CloseBufferParamsSchema = Schema.Struct({
  uri: Schema.String,
});

export const UndoRedoParamsSchema = Schema.Struct({
  uri: Schema.String,
});

export const ResolveDiskConflictParamsSchema = Schema.Struct({
  uri: Schema.String,
  resolution: Schema.Literals(["keep_buffer", "reload_disk"]),
});

export const UpdateSelectionParamsSchema = Schema.Struct({
  uri: Schema.String,
  selection: SelectionRangeSchema,
});

export const ViewportLineSchema = Schema.Struct({
  number: Schema.Number,
  text: Schema.String,
});

export const UpdateViewportParamsSchema = Schema.Struct({
  uri: Schema.String,
  rev: Schema.Number,
  firstVisibleLine: Schema.Number,
  lastVisibleLine: Schema.Number,
  cursorLine: Schema.Number,
  cursorColumn: Schema.Number,
  selection: SelectionRangeSchema,
  visibleLines: Schema.Array(ViewportLineSchema),
});

export type HelloFrame = typeof HelloFrameSchema.Type;
export type RequestFrame = typeof RequestFrameSchema.Type;
