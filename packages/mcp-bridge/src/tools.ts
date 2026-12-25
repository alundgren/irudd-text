import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { McpServer, Tool, Toolkit } from "effect/ai";
import type { DocumentUri } from "@irudd-text/core";
import {
  BufferReadResultSchema,
  EntryOnDiskSchema,
  FolderRecordSchema,
  FolderSearchResultSchema,
  MarkSchema,
  OpenBufferSummarySchema,
  ReadDirectoryResultSchema,
  SceneSchema,
  ArrangementSchema,
  WindowSettingsSchema,
  QuestionSchema,
  ViewportSnapshotSchema,
  type AuthorityIpcClient,
  type AuthorityResult,
} from "@irudd-text/authority";
import { DESK_TOOLS, createDeskHandlers, introduceAgent } from "./desk-tools.ts";
import { OpenedFileSchema, withoutSelection } from "./opened-file.ts";
import { TEXT_TOOLS, createTextHandlers } from "./text-tools.ts";
import { McpToolFailureSchema, toToolFailure } from "./tool-failure.ts";
import { WALK_TOOLS, createWalkHandlers } from "./walk-tools.ts";
import { WINDOW_TOOLS, createWindowHandlers } from "./window-tools.ts";

const DEFAULT_DIRECTORY_READ_LIMIT = 500;

const FileListSchema = Schema.Struct({
  isShown: Schema.Boolean,
  openFolders: Schema.Array(Schema.String),
});

const EditorOpenTool = Tool.make("editor_open", {
  description:
    "Open a local folder and/or a file in irudd-text using absolute paths, optionally at a 1-based line and column. Both open in the window right away, as when the user opens them. An opened folder fills the file list with what is directly in it; use file_list_show to bring the list into view or open folders in it.",
  parameters: Schema.Struct({
    folderPath: Schema.optionalKey(Schema.String),
    filePath: Schema.optionalKey(Schema.String),
    line: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    column: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  }),
  success: Schema.Struct({
    folder: Schema.optionalKey(FolderRecordSchema),
    file: Schema.optionalKey(OpenedFileSchema),
  }),
  failure: McpToolFailureSchema,
});

const FileListShowTool = Tool.make("file_list_show", {
  description:
    "Show a file or folder in the file list (the file explorer) beside the open files. Brings the list into view if it is hidden, opens the folders above the path, scrolls to it, and opens (expands) the folder itself when it is one; isOpen false closes (collapses) it instead. Takes an absolute path: the folder open in the window, to show the list from its top, or anything inside it. To make another folder the open one, use editor_open. Returns the file list as it is afterwards.",
  parameters: Schema.Struct({
    path: Schema.String,
    isOpen: Schema.optionalKey(Schema.Boolean),
  }),
  success: FileListSchema,
  failure: McpToolFailureSchema,
});

const NewEntryParamsSchema = Schema.Struct({ folderPath: Schema.String, name: Schema.String });

const FileCreateTool = Tool.make("file_create", {
  description:
    "Make a new empty file with this name in an existing folder, and open it in the window. Fails when the name is taken. Write into it with buffer_edit, using the loadId and rev returned here, and then buffer_save.",
  parameters: NewEntryParamsSchema,
  success: OpenedFileSchema,
  failure: McpToolFailureSchema,
});

const FolderCreateTool = Tool.make("folder_create", {
  description:
    "Make a new empty folder with this name in an existing folder, and show it in the file list. Fails when the name is taken.",
  parameters: NewEntryParamsSchema,
  success: EntryOnDiskSchema,
  failure: McpToolFailureSchema,
});

const EntryRenameTool = Tool.make("entry_rename", {
  description:
    "Give a file or folder a new name where it is. Prefer this over renaming it on disk yourself: open files keep their unsaved text, undo and marks. name is only the new name, not a path. Returns the new path and uri.",
  parameters: Schema.Struct({ path: Schema.String, name: Schema.String }),
  success: EntryOnDiskSchema,
  failure: McpToolFailureSchema,
});

const EntryDeleteTool = Tool.make("entry_delete", {
  description:
    "Move a file or folder to the system trash, where the user can get it back. Files open in the window are closed, except ones with unsaved text, which stay open.",
  parameters: Schema.Struct({ path: Schema.String }),
  success: Schema.Struct({ deleted: Schema.Literal(true) }),
  failure: McpToolFailureSchema,
});

const DirectoryReadTool = Tool.make("directory_read", {
  description:
    "Read the direct entries of a single local directory from the filesystem (directories first, sorted naturally, including dotfiles and empty directories). Never scans recursively. Returns one page of up to limit entries (500 by default). When nextCursor is present there are more entries: pass it back as cursor with the same path to read the next page. totalEntries counts the whole directory.",
  parameters: Schema.Struct({
    path: Schema.String,
    limit: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    cursor: Schema.optionalKey(Schema.String),
  }),
  success: ReadDirectoryResultSchema,
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

const FolderSearchTool = Tool.make("folder_search", {
  description:
    "Search text across files in a folder, given as an absolute path, including the user's unsaved edits in open files. Searches all text files on disk (including dotfiles) and skips binary files. The query is a single line of plain text and ignores case unless regex or caseSensitive is true. Returns the first match on each line with a 1-based line and column; very long lines are shortened around the match. truncated means there are more matches than limit (500 by default, 5000 at most). Pass a returned uri as filePath to editor_open to open it.",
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
    "Everything there is to see in the editor: the open folder and all folders opened before, the file list (whether it is shown, and which folders are open in it, relative to the open folder, whose own contents are always listed), open buffers and the active buffer URI, how the user's files are arranged (shown: the one or two files filling the window, from the left; share: the part the left one of two gets; sheets: all files; those not shown are in the stash, in that order, and stashed on a shown one says that it came from there and goes back when another file takes its place; walk says which step of a walk the user is at, and the values they watch), the marks not sent yet, the questions sent with their answers, the files agents have laid out, the attached window viewport snapshot (the text the human currently sees on screen), and the window settings. window_look takes a picture of it all.",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({
    folder: Schema.optionalKey(FolderRecordSchema),
    folders: Schema.Array(FolderRecordSchema),
    fileList: FileListSchema,
    buffers: Schema.Array(OpenBufferSummarySchema),
    activeUri: Schema.optionalKey(Schema.String),
    windowAttached: Schema.Boolean,
    viewport: Schema.optionalKey(ViewportSnapshotSchema),
    arrangement: Schema.optionalKey(
      Schema.Struct(Struct.pick(ArrangementSchema.fields, ["sheets", "shown", "share"])),
    ),
    unsentMarks: Schema.Array(MarkSchema),
    scenes: Schema.Array(SceneSchema),
    questions: Schema.Array(QuestionSchema.mapFields(Struct.omit(["picturePaths"]))),
    settings: Schema.NullOr(WindowSettingsSchema),
  }),
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

export const EditorMcpToolkit = Toolkit.make(
  EditorOpenTool,
  FileListShowTool,
  FileCreateTool,
  FolderCreateTool,
  EntryRenameTool,
  EntryDeleteTool,
  DirectoryReadTool,
  FolderSearchTool,
  BufferReadTool,
  BufferEditTool,
  BufferSaveTool,
  EditorStateTool,
  ...TEXT_TOOLS,
  ...WINDOW_TOOLS,
  ...WALK_TOOLS,
  ...DESK_TOOLS,
);

async function readFileList(
  client: AuthorityIpcClient,
  { folder, settings }: Pick<AuthorityResult<"loadDesk">, "folder" | "settings">,
): Promise<typeof FileListSchema.Type> {
  return {
    isShown: settings?.filesOpen ?? false,
    openFolders: folder ? await client.call("getExpandedPaths", { folderId: folder.folderId }) : [],
  };
}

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
          ...(file ? { file: withoutSelection(file) } : {}),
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
  const inTheWindow = <Result>(work: () => Promise<Result>) =>
    introduceAgent(client).pipe(
      Effect.andThen(Effect.tryPromise({ try: work, catch: toToolFailure })),
    );
  const handlers = EditorMcpToolkit.toLayer({
    ...createTextHandlers(client),
    ...createWindowHandlers(client),
    ...createWalkHandlers(client),
    ...createDeskHandlers(client),

    editor_open: (params) =>
      introduceAgent(client).pipe(Effect.andThen(handleEditorOpen(client, params))),

    file_list_show: (params) =>
      inTheWindow(async () => {
        await client.call("showInFileList", params);
        return readFileList(client, await client.call("loadDesk", {}));
      }),

    file_create: (params) =>
      inTheWindow(async () => withoutSelection(await client.call("createFile", params))),

    folder_create: (params) => inTheWindow(() => client.call("createFolder", params)),

    entry_rename: (params) => inTheWindow(() => client.call("renameEntry", params)),

    entry_delete: (params) =>
      inTheWindow(async () => {
        await client.call("deleteEntry", params);
        return { deleted: true as const };
      }),

    directory_read: ({ path, limit = DEFAULT_DIRECTORY_READ_LIMIT, cursor }) =>
      Effect.tryPromise({
        try: (signal) => client.call("readDirectory", { path, limit, cursor }, { signal }),
        catch: toToolFailure,
      }),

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
          const { folder, questions, scenes, settings } = await client.call("loadDesk", {});
          return {
            ...(folder ? { folder } : {}),
            folders: [...snapshot.folders],
            fileList: await readFileList(client, { folder, settings }),
            buffers: [...snapshot.buffers],
            ...(snapshot.activeUri ? { activeUri: snapshot.activeUri } : {}),
            windowAttached: snapshot.windowAttached,
            unsentMarks: [...(snapshot.arrangement?.drafts ?? [])],
            scenes: [...scenes],
            questions: questions.map(({ picturePaths: _paths, ...question }) => question),
            settings,
            ...(snapshot.arrangement
              ? { arrangement: Struct.pick(snapshot.arrangement, ["sheets", "shown", "share"]) }
              : {}),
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
