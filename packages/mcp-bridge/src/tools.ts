import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpServer, Tool, Toolkit } from "effect/ai";
import type { DocumentUri } from "@irudd-text/core";
import type { AuthorityIpcClient } from "@irudd-text/authority";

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

const EditorOpenTool = Tool.make("editor_open", {
  description:
    "Open a local folder (or git worktree) and/or a file in irudd-text, optionally jumping to a 1-based line and column.",
  parameters: Schema.Struct({
    folderPath: Schema.optionalKey(Schema.String),
    filePath: Schema.optionalKey(Schema.String),
    line: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    column: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    error: Schema.optionalKey(Schema.String),
    folder: Schema.optionalKey(FolderRecordSchema),
    file: Schema.optionalKey(
      Schema.Struct({
        uri: Schema.String,
        rev: Schema.Number,
        lineCount: Schema.Number,
        dirty: Schema.Boolean,
        recoveredFromStore: Schema.Boolean,
      }),
    ),
  }),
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
    ok: Schema.Boolean,
    error: Schema.optionalKey(Schema.String),
    uri: Schema.optionalKey(Schema.String),
    rev: Schema.optionalKey(Schema.Number),
    dirty: Schema.optionalKey(Schema.Boolean),
    readOnly: Schema.optionalKey(Schema.Boolean),
    hasDiskConflict: Schema.optionalKey(Schema.Boolean),
    totalLines: Schema.optionalKey(Schema.Number),
    startLine: Schema.optionalKey(Schema.Number),
    endLine: Schema.optionalKey(Schema.Number),
    truncated: Schema.optionalKey(Schema.Boolean),
    lines: Schema.optionalKey(Schema.Array(ViewportLineSchema)),
  }),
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
    "Edit an open irudd-text buffer in memory (always buffer-only, never writes to disk automatically). Supply baseRev from buffer_read; disjoint concurrent edits rebase while overlapping edits return a conflict with current text.",
  parameters: Schema.Struct({
    uri: Schema.String,
    baseRev: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    edits: Schema.Array(Schema.Union([LineEditInputSchema, MatchEditInputSchema])),
  }),
  success: Schema.Struct({
    applied: Schema.Boolean,
    saved: Schema.Boolean,
    conflict: Schema.Boolean,
    rebased: Schema.Boolean,
    rev: Schema.optionalKey(Schema.Number),
    dirty: Schema.optionalKey(Schema.Boolean),
    error: Schema.optionalKey(Schema.String),
    conflictRegion: Schema.optionalKey(ConflictRegionSchema),
  }),
});

const BufferSaveTool = Tool.make("buffer_save", {
  description: "Explicitly write an open irudd-text buffer to disk.",
  parameters: Schema.Struct({
    uri: Schema.String,
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    uri: Schema.optionalKey(Schema.String),
    rev: Schema.optionalKey(Schema.Number),
    saved: Schema.Boolean,
    error: Schema.optionalKey(Schema.String),
  }),
});

const EditorStateTool = Tool.make("editor_state", {
  description:
    "Inspect open folders, open buffers, active buffer URI, and the attached window viewport snapshot (what the human currently sees on screen).",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({
    ok: Schema.Boolean,
    error: Schema.optionalKey(Schema.String),
    folders: Schema.optionalKey(Schema.Array(FolderRecordSchema)),
    buffers: Schema.optionalKey(Schema.Array(BufferSummarySchema)),
    activeUri: Schema.optionalKey(Schema.String),
    windowAttached: Schema.optionalKey(Schema.Boolean),
    viewport: Schema.optionalKey(ViewportSnapshotSchema),
  }),
}).annotate(Tool.Readonly, true);

export const EditorMcpToolkit = Toolkit.make(
  EditorOpenTool,
  BufferReadTool,
  BufferEditTool,
  BufferSaveTool,
  EditorStateTool,
);

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createEditorMcpRegistrations(
  client: AuthorityIpcClient,
): Layer.Layer<never, never, McpServer.McpServer> {
  const handlers = EditorMcpToolkit.toLayer({
    editor_open: (params) =>
      Effect.promise(async () => {
        if (!params.folderPath && !params.filePath) {
          return { ok: false, error: "Provide folderPath, filePath, or both." };
        }
        try {
          const folder = params.folderPath ? await client.openFolder(params.folderPath) : undefined;
          const file = params.filePath
            ? await client.openFile(params.filePath, {
                line: params.line,
                column: params.column,
              })
            : undefined;
          return {
            ok: true,
            ...(folder ? { folder } : {}),
            ...(file
              ? {
                  file: {
                    uri: file.uri,
                    rev: file.rev,
                    lineCount: file.lineCount,
                    dirty: file.dirty,
                    recoveredFromStore: file.recoveredFromStore,
                  },
                }
              : {}),
          };
        } catch (error) {
          return { ok: false, error: formatError(error) };
        }
      }),

    buffer_read: (params) =>
      Effect.promise(async () => {
        try {
          const result = await client.readBuffer({
            uri: params.uri as DocumentUri,
            startLine: params.startLine,
            endLine: params.endLine,
            maxBytes: params.maxBytes,
          });
          return {
            ok: true,
            uri: result.uri,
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
        } catch (error) {
          return { ok: false, error: formatError(error) };
        }
      }),

    buffer_edit: (params) =>
      Effect.promise(async () => {
        try {
          const outcome = await client.editBuffer({
            uri: params.uri as DocumentUri,
            baseRev: params.baseRev,
            edits: params.edits,
          });
          return {
            applied: outcome.applied,
            saved: outcome.saved,
            conflict: outcome.conflict,
            rebased: outcome.rebased,
            rev: outcome.rev,
            dirty: outcome.dirty,
            ...(outcome.error ? { error: outcome.error } : {}),
            ...(outcome.conflictRegion ? { conflictRegion: outcome.conflictRegion } : {}),
          };
        } catch (error) {
          return {
            applied: false,
            saved: false,
            conflict: false,
            rebased: false,
            error: formatError(error),
          };
        }
      }),

    buffer_save: (params) =>
      Effect.promise(async () => {
        try {
          const result = await client.saveBuffer(params.uri as DocumentUri);
          return {
            ok: true,
            uri: result.uri,
            rev: result.rev,
            saved: result.saved,
          };
        } catch (error) {
          return { ok: false, saved: false, error: formatError(error) };
        }
      }),

    editor_state: () =>
      Effect.promise(async () => {
        try {
          const snapshot = await client.getEditorState();
          return {
            ok: true,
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
        } catch (error) {
          return { ok: false, error: formatError(error) };
        }
      }),
  });

  return McpServer.toolkit(EditorMcpToolkit).pipe(Layer.provide(handlers));
}
