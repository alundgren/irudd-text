import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { McpServer, Tool, Toolkit } from "effect/ai";
import type { DocumentUri } from "@irudd-text/core";
import {
  AuthorityError,
  AuthorityUnavailableError,
  BufferReadResultSchema,
  FolderRecordSchema,
  FolderSearchResultSchema,
  OpenBufferSummarySchema,
  OpenFileResultSchema,
  ViewportSnapshotSchema,
  type AuthorityIpcClient,
} from "@irudd-text/authority";

const ConflictRegionSchema = Schema.Struct({
  startLine: Schema.Number,
  endLine: Schema.Number,
  currentText: Schema.String,
  truncated: Schema.optionalKey(Schema.Boolean),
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
  if (error instanceof AuthorityUnavailableError || error instanceof AuthorityError) {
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
    file: Schema.optionalKey(OpenFileResultSchema.mapFields(Struct.omit(["selection"]))),
  }),
  failure: McpToolFailureSchema,
});

const FolderSearchTool = Tool.make("folder_search", {
  description:
    "Search text in a folder, given as an absolute path, including the user's unsaved edits, which a search on disk misses. Skips ignored and binary files. The query is a single line of plain text and ignores case unless regex or caseSensitive is true. Returns the first match on each line with a 1-based line and column; very long lines are shortened around the match. truncated means there are more matches than limit (500 by default, 5000 at most). Pass a returned uri as filePath to editor_open to open it.",
  parameters: Schema.Struct({
    folderPath: Schema.String,
    query: Schema.String,
    regex: Schema.optionalKey(Schema.Boolean),
    caseSensitive: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  }),
  success: FolderSearchResultSchema,
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

const BufferReadTool = Tool.make("buffer_read", {
  description:
    "Read a bounded line range of an open irudd-text buffer, including unsaved edits, current revision, and dirty/conflict status. Prefer this over native file reads when inspecting live or unsaved editor buffers.",
  parameters: Schema.Struct({
    uri: Schema.String,
    startLine: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    endLine: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    maxBytes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1_024))),
  }),
  success: BufferReadResultSchema,
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

const ReplaceEditInputSchema = Schema.Struct({
  kind: Schema.Literal("replace"),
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
    "Edit an open irudd-text buffer in memory (always buffer-only, never writes to disk automatically). All edits in one call resolve simultaneously against the buffer snapshot at (loadId, baseRev), not sequentially. Use match edits (oldText -> newText, with literal \\n) for targeted edits, or a single replace edit for empty buffers or full-buffer rewrites. Pass the loadId and baseRev from the buffer_read (or editor_open) that the edit is based on; disjoint concurrent edits rebase while overlapping edits fail with a conflict and bounded current region text.",
  parameters: Schema.Struct({
    uri: Schema.String,
    loadId: Schema.String,
    baseRev: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    edits: Schema.Array(Schema.Union([ReplaceEditInputSchema, MatchEditInputSchema])),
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
    buffers: Schema.Array(OpenBufferSummarySchema),
    activeUri: Schema.optionalKey(Schema.String),
    windowAttached: Schema.Boolean,
    viewport: Schema.optionalKey(ViewportSnapshotSchema),
  }),
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

export const EditorMcpToolkit = Toolkit.make(
  EditorOpenTool,
  FolderSearchTool,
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
        const folder = params.folderPath
          ? await client.call("openFolder", { path: params.folderPath })
          : undefined;
        const file = params.filePath
          ? await client.call("openFile", {
              path: params.filePath,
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
    readonly edits: readonly (
      | typeof ReplaceEditInputSchema.Type
      | typeof MatchEditInputSchema.Type
    )[];
  },
) {
  return Effect.gen(function* () {
    const outcome = yield* Effect.tryPromise({
      try: () =>
        client.call("editBuffer", {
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

    folder_search: ({ folderPath, ...search }) =>
      Effect.tryPromise({
        try: () => client.call("searchFolder", { ...search, path: folderPath }),
        catch: toToolFailure,
      }),

    buffer_read: (params) =>
      Effect.tryPromise({
        try: () => client.call("readBuffer", { ...params, uri: params.uri as DocumentUri }),
        catch: toToolFailure,
      }),

    buffer_edit: (params) => handleBufferEdit(client, params),

    buffer_save: (params) =>
      Effect.gen(function* () {
        const result = yield* Effect.tryPromise({
          try: () =>
            client.call("saveBuffer", {
              uri: params.uri as DocumentUri,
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
          const snapshot = await client.call("getEditorState", {});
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
