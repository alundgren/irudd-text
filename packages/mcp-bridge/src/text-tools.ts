import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";
import {
  FolderFilesSchema,
  OpenBufferSummarySchema,
  UnsavedWorkSchema,
  type AuthorityIpcClient,
} from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { OpenedFileSchema, withoutSelection } from "./opened-file.ts";
import { McpToolFailureSchema, toToolFailure } from "./tool-failure.ts";

const DEFAULT_FILES_LISTED = 2_000;

const BufferParams = Schema.Struct({ uri: Schema.String });

const BufferNewTool = Tool.make("buffer_new", {
  description:
    "Open a new file that has no name yet, with optional text in it. Give it a name with buffer_save_as. To make a named file in a folder at once, use file_create.",
  parameters: Schema.Struct({ text: Schema.optionalKey(Schema.String) }),
  success: OpenedFileSchema,
  failure: McpToolFailureSchema,
});

const BufferSaveAsTool = Tool.make("buffer_save_as", {
  description:
    "Save a file that has no name yet (an untitled: uri) at an absolute path. Fails when something is there, unless mayReplace is true. Returns the file under its new uri.",
  parameters: Schema.Struct({
    uri: Schema.String,
    path: Schema.String,
    mayReplace: Schema.optionalKey(Schema.Boolean),
  }),
  success: OpenedFileSchema,
  failure: McpToolFailureSchema,
});

const BufferHistoryTool = Tool.make("buffer_history", {
  description:
    "Undo or redo your own last edit in an open file. Everyone has their own history, so this never takes back what the user typed.",
  parameters: Schema.Struct({
    uri: Schema.String,
    direction: Schema.Literals(["undo", "redo"]),
  }),
  success: Schema.Struct({ changed: Schema.Boolean, rev: Schema.Number, dirty: Schema.Boolean }),
  failure: McpToolFailureSchema,
});

const BufferResolveConflictTool = Tool.make("buffer_resolve_conflict", {
  description:
    "Settle a file that changed on disk while it had unsaved text: keep_buffer keeps the text in the editor, reload_disk takes the text on disk and drops the unsaved text.",
  parameters: Schema.Struct({
    uri: Schema.String,
    resolution: Schema.Literals(["keep_buffer", "reload_disk"]),
  }),
  success: OpenBufferSummarySchema,
  failure: McpToolFailureSchema,
});

const UnsavedListTool = Tool.make("unsaved_list", {
  description:
    "List all files with unsaved text, also those that are no longer open in the window or were left from an earlier run.",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({ unsaved: Schema.Array(UnsavedWorkSchema) }),
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

const UnsavedDiscardTool = Tool.make("unsaved_discard", {
  description:
    "Throw away the unsaved text of a file that is not open. It cannot be brought back. For an open file, use window_act with close.",
  parameters: BufferParams,
  success: Schema.Struct({ discarded: Schema.Literal(true) }),
  failure: McpToolFailureSchema,
});

const FolderFilesTool = Tool.make("folder_files", {
  description:
    "List the paths of all files in a folder and the folders inside it, relative to it, for finding a file by name. truncated means there are more than limit (2000 by default).",
  parameters: Schema.Struct({
    folderPath: Schema.String,
    limit: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  }),
  success: FolderFilesSchema,
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

export const TEXT_TOOLS = [
  BufferNewTool,
  BufferSaveAsTool,
  BufferHistoryTool,
  BufferResolveConflictTool,
  UnsavedListTool,
  UnsavedDiscardTool,
  FolderFilesTool,
] as const;

function attempt<Result>(work: () => Promise<Result>) {
  return Effect.tryPromise({ try: work, catch: toToolFailure });
}

export function createTextHandlers(client: AuthorityIpcClient) {
  return {
    buffer_new: ({ text }: { readonly text?: string }) =>
      attempt(async () => withoutSelection(await client.call("createUntitled", { content: text }))),

    buffer_save_as: ({
      uri,
      path,
      mayReplace = false,
    }: {
      readonly uri: string;
      readonly path: string;
      readonly mayReplace?: boolean;
    }) =>
      attempt(async () =>
        withoutSelection(
          await client.call("saveUntitledAs", { uri: uri as DocumentUri, path, mayReplace }),
        ),
      ),

    buffer_history: ({
      uri,
      direction,
    }: {
      readonly uri: string;
      readonly direction: "undo" | "redo";
    }) =>
      attempt(async () => {
        const { applied, rev, dirty } = await client.call(direction, { uri: uri as DocumentUri });
        return { changed: applied, rev, dirty };
      }),

    buffer_resolve_conflict: ({
      uri,
      resolution,
    }: {
      readonly uri: string;
      readonly resolution: "keep_buffer" | "reload_disk";
    }) =>
      attempt(() => client.call("resolveDiskConflict", { uri: uri as DocumentUri, resolution })),

    unsaved_list: () =>
      attempt(async () => ({ unsaved: await client.call("listUnsavedWork", {}) })),

    unsaved_discard: ({ uri }: { readonly uri: string }) =>
      attempt(async () => {
        await client.call("discardUnsavedWork", { uri: uri as DocumentUri });
        return { discarded: true as const };
      }),

    folder_files: ({
      folderPath,
      limit = DEFAULT_FILES_LISTED,
    }: {
      readonly folderPath: string;
      readonly limit?: number;
    }) => attempt(() => client.call("listFolderFiles", { path: folderPath, limit })),
  };
}
