import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpServer, Tool, Toolkit } from "effect/ai";
import type { DocumentUri } from "@irudd-text/core";
import { AuthorityUnavailableError, type AuthorityIpcClient } from "@irudd-text/authority";

const SelectionSchema = Schema.Struct({
  anchor: Schema.Number,
  head: Schema.Number,
});

const FolderRecordSchema = Schema.Struct({
  folderId: Schema.String,
  rootUri: Schema.String,
  rootPath: Schema.String,
  isGitRepo: Schema.Boolean,
  isWorktree: Schema.Boolean,
  openedAtMs: Schema.Number,
});

const BufferSummarySchema = Schema.Struct({
  uri: Schema.String,
  loadId: Schema.String,
  rev: Schema.Number,
  lineCount: Schema.Number,
  dirty: Schema.Boolean,
  readOnly: Schema.Boolean,
  hasDiskConflict: Schema.Boolean,
});

const ViewportLineSchema = Schema.Struct({
  number: Schema.Number,
  text: Schema.String,
});

const ViewportSnapshotSchema = Schema.Struct({
  uri: Schema.String,
  rev: Schema.Number,
  firstVisibleLine: Schema.Number,
  lastVisibleLine: Schema.Number,
  cursorLine: Schema.Number,
  cursorColumn: Schema.Number,
  selection: SelectionSchema,
  visibleLines: Schema.Array(ViewportLineSchema),
});

const ConflictRegionSchema = Schema.Struct({
  startLine: Schema.Number,
  endLine: Schema.Number,
  currentText: Schema.String,
});

export const McpToolFailureSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  currentLoadId: Schema.optionalKey(Schema.String),
  currentRev: Schema.optionalKey(Schema.Number),
  conflictRegion: Schema.optionalKey(ConflictRegionSchema),
});

type McpToolFailure = typeof McpToolFailureSchema.Type;

function toToolFailure(error: unknown): McpToolFailure {
  if (error instanceof AuthorityUnavailableError) {
    return { code: error.code, message: error.message };
  }
  return {
    code: "authority_error",
    message: error instanceof Error ? error.message : String(error),
  };
}

const EditorOpenTool = Tool.make("editor_open", {
  description:
    "Open a local folder (or git worktree) and/or a file in irudd-text using absolute paths, optionally jumping to a 1-based line and column.",
  parameters: Schema.Struct({
    folderPath: Schema.optionalKey(Schema.String),
    filePath: Schema.optionalKey(Schema.String),
    line: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    column: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  }),
  success: Schema.Struct({
    folder: Schema.optionalKey(FolderRecordSchema),
    file: Schema.optionalKey(
      Schema.Struct({
        uri: Schema.String,
        loadId: Schema.String,
        rev: Schema.Number,
        lineCount: Schema.Number,
        dirty: Schema.Boolean,
        readOnly: Schema.Boolean,
        recoveredFromStore: Schema.Boolean,
      }),
    ),
  }),
  failure: McpToolFailureSchema,
});

const BufferReadTool = Tool.make("buffer_read", {
  description:
    "Read a bounded line range of an open irudd-text buffer, including unsaved edits, current revision, and dirty/conflict status. Prefer this over native file reads when inspecting live or unsaved editor buffers.",
  parameters: Schema.Struct({
    uri: Schema.String,
    startLine: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    endLine: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    maxBytes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1_024))),
  }),
  success: Schema.Struct({
    uri: Schema.String,
    loadId: Schema.String,
    rev: Schema.Number,
    dirty: Schema.Boolean,
    readOnly: Schema.Boolean,
    hasDiskConflict: Schema.Boolean,
    totalLines: Schema.Number,
    startLine: Schema.Number,
    endLine: Schema.Number,
    truncated: Schema.Boolean,
    lines: Schema.Array(ViewportLineSchema),
  }),
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

const LineEditInputSchema = Schema.Struct({
  kind: Schema.Literal("lines"),
  startLine: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  endLine: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  text: Schema.String,
});

const MatchEditInputSchema = Schema.Struct({
  kind: Schema.Literal("match"),
  oldText: Schema.String,
  newText: Schema.String,
  occurrence: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
});

const BufferEditTool = Tool.make("buffer_edit", {
  description:
    "Edit an open irudd-text buffer in memory (always buffer-only, never writes to disk automatically). All edits in one call resolve simultaneously against the buffer snapshot at (loadId, baseRev), not sequentially. Line edits replace the text of lines startLine..endLine inclusive (without removing trailing line breaks); use match edits to delete whole lines including newlines. Supply loadId and baseRev from buffer_read; disjoint concurrent edits rebase while overlapping edits fail with a conflict and current region text.",
  parameters: Schema.Struct({
    uri: Schema.String,
    loadId: Schema.String,
    baseRev: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    edits: Schema.Array(Schema.Union([LineEditInputSchema, MatchEditInputSchema])),
  }),
  success: Schema.Struct({
    applied: Schema.Literal(true),
    saved: Schema.Literal(false),
    rebased: Schema.Boolean,
    loadId: Schema.String,
    rev: Schema.Number,
    dirty: Schema.Boolean,
  }),
  failure: McpToolFailureSchema,
});

const BufferSaveTool = Tool.make("buffer_save", {
  description:
    "Explicitly write an open irudd-text buffer to disk. Fails with disk_conflict if the file changed externally unless force is true.",
  parameters: Schema.Struct({
    uri: Schema.String,
    force: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    uri: Schema.String,
    loadId: Schema.String,
    rev: Schema.Number,
    saved: Schema.Literal(true),
  }),
  failure: McpToolFailureSchema,
});

const EditorStateTool = Tool.make("editor_state", {
  description:
    "Inspect open folders, open buffers, active buffer URI, and the attached window viewport snapshot (what the human currently sees on screen).",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({
    folders: Schema.Array(FolderRecordSchema),
    buffers: Schema.Array(BufferSummarySchema),
    activeUri: Schema.optionalKey(Schema.String),
    windowAttached: Schema.Boolean,
    viewport: Schema.optionalKey(ViewportSnapshotSchema),
  }),
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

export const EditorMcpToolkit = Toolkit.make(
  EditorOpenTool,
  BufferReadTool,
  BufferEditTool,
  BufferSaveTool,
  EditorStateTool,
);

function handleEditorOpen(
  client: AuthorityIpcClient,
  params: {
    readonly folderPath?: string | undefined;
    readonly filePath?: string | undefined;
    readonly line?: number | undefined;
    readonly column?: number | undefined;
  },
) {
  return Effect.gen(function* () {
    if (!params.folderPath && !params.filePath) {
      return yield* Effect.fail({
        code: "invalid_params",
        message: "Provide folderPath, filePath, or both.",
      });
    }
    return yield* Effect.tryPromise({
      try: async () => {
        const folder = params.folderPath ? await client.openFolder(params.folderPath) : undefined;
        const file = params.filePath
          ? await client.openFile(params.filePath, {
              line: params.line,
              column: params.column,
            })
          : undefined;
        return {
          ...(folder ? { folder } : {}),
          ...(file
            ? {
                file: {
                  uri: file.uri,
                  loadId: file.loadId,
                  rev: file.rev,
                  lineCount: file.lineCount,
                  dirty: file.dirty,
                  readOnly: file.readOnly,
                  recoveredFromStore: file.recoveredFromStore,
                },
              }
            : {}),
        };
      },
      catch: toToolFailure,
    });
  });
}

function handleBufferEdit(
  client: AuthorityIpcClient,
  params: {
    readonly uri: string;
    readonly loadId: string;
    readonly baseRev: number;
    readonly edits: readonly (typeof LineEditInputSchema.Type | typeof MatchEditInputSchema.Type)[];
  },
) {
  return Effect.gen(function* () {
    const outcome = yield* Effect.tryPromise({
      try: () =>
        client.editBuffer({
          uri: params.uri as DocumentUri,
          loadId: params.loadId,
          baseRev: params.baseRev,
          edits: params.edits,
        }),
      catch: toToolFailure,
    });
    if (!outcome.applied) {
      const code = outcome.reloaded
        ? "buffer_reloaded"
        : outcome.conflict
          ? "edit_conflict"
          : "edit_rejected";
      return yield* Effect.fail({
        code,
        message: outcome.error ?? "Edit rejected.",
        ...(outcome.loadId ? { currentLoadId: outcome.loadId } : {}),
        currentRev: outcome.rev,
        ...(outcome.conflictRegion ? { conflictRegion: outcome.conflictRegion } : {}),
      });
    }
    return {
      applied: true as const,
      saved: false as const,
      rebased: outcome.rebased,
      loadId: outcome.loadId ?? params.loadId,
      rev: outcome.rev,
      dirty: outcome.dirty,
    };
  });
}

export function createEditorMcpRegistrations(
  client: AuthorityIpcClient,
): Layer.Layer<never, never, McpServer.McpServer> {
  const handlers = EditorMcpToolkit.toLayer({
    editor_open: (params) => handleEditorOpen(client, params),

    buffer_read: (params) =>
      Effect.tryPromise({
        try: async () => {
          const result = await client.readBuffer({
            uri: params.uri as DocumentUri,
            startLine: params.startLine,
            endLine: params.endLine,
            maxBytes: params.maxBytes,
          });
          return {
            uri: result.uri,
            loadId: result.loadId,
            rev: result.rev,
            dirty: result.dirty,
            readOnly: result.readOnly,
            hasDiskConflict: result.hasDiskConflict,
            totalLines: result.totalLines,
            startLine: result.startLine,
            endLine: result.endLine,
            truncated: result.truncated,
            lines: [...result.lines],
          };
        },
        catch: toToolFailure,
      }),

    buffer_edit: (params) => handleBufferEdit(client, params),

    buffer_save: (params) =>
      Effect.gen(function* () {
        const result = yield* Effect.tryPromise({
          try: () =>
            client.saveBuffer(params.uri as DocumentUri, {
              force: params.force,
            }),
          catch: toToolFailure,
        });
        if (!result.saved) {
          return yield* Effect.fail({
            code: result.conflict ? "disk_conflict" : "save_rejected",
            message: result.error ?? "Buffer could not be saved.",
            currentLoadId: result.loadId,
            currentRev: result.rev,
          });
        }
        return {
          uri: result.uri,
          loadId: result.loadId,
          rev: result.rev,
          saved: true as const,
        };
      }),

    editor_state: () =>
      Effect.tryPromise({
        try: async () => {
          const snapshot = await client.getEditorState();
          return {
            folders: [...snapshot.folders],
            buffers: [...snapshot.buffers],
            ...(snapshot.activeUri ? { activeUri: snapshot.activeUri } : {}),
            windowAttached: snapshot.windowAttached,
            ...(snapshot.viewport
              ? {
                  viewport: {
                    ...snapshot.viewport,
                    visibleLines: [...snapshot.viewport.visibleLines],
                  },
                }
              : {}),
          };
        },
        catch: toToolFailure,
      }),
  });

  return McpServer.toolkit(EditorMcpToolkit).pipe(Layer.provide(handlers));
}
