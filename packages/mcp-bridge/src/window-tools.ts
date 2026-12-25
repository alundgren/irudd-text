import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";
import { WindowActionSchema, type AuthorityIpcClient } from "@irudd-text/authority";
import { introduceAgent } from "./desk-tools.ts";
import { McpToolFailureSchema, toToolFailure } from "./tool-failure.ts";

const WindowLookTool = Tool.make("window_look", {
  description:
    "Take a picture of the whole irudd-text window as it is now, once it has stopped moving, also when it lies behind other windows or is minimised. Returns the absolute path of a PNG file to open.",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({ picturePath: Schema.String }),
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

const WindowActTool = Tool.make("window_act", {
  description: [
    "Do one thing in the irudd-text window, the way the user would by hand. One or two files fill the window. A file is either in the window or in the stash above it, never in both. When another file takes its place in the window, one that came from the stash goes back to where it was there, and any other is let go, unless it has something unsaved. editor_state lists them all. Uris are those of files in the window or the stash.",
    "show: bring a file into the window, also a picture from disk. at left or right lets it share the window with the file already there, and full gives it the whole window; without at it takes the place of the active file.",
    "close: close a file, also in the stash. One with unsaved text needs unsavedText.",
    "change_view: text, both, or preview, for Markdown, HTML and pictures.",
    "share_window: how much of the window the left one of two files gets, from 0.1 to 0.9.",
    "put_away: take a file out of the window and into the stash.",
    "move_in_stash: place a file after another one in the stash, or first when after is null.",
    "walk: go to a step of a walk (see walk_show) by its id, turn its small steps on or off with everyStep, and watch or stopWatching a value such as replica.pending.length.",
    "undo_arranging: take back the last move, change of share or close.",
    "stash: open the stash over the whole window, or go back down. words shows only the files whose name or folder has them.",
    "close_up: let the preview of a Markdown or HTML file, or a picture, fill the window for a while, whatever view the file is in; null uri goes back. zoom (1 to 8) enlarges it further, and middle says which part of what shows at zoom 1 comes to the middle, as x and y from 0 to 1.",
    "move_message_box: move the box that marks and messages are sent from when it covers something. x goes from 0 (left) to 1 (right) and y from 0 (top) to 1 (bottom); it starts at 0.5, 1.",
    "select: select text by 1-based lines and columns, and scroll to it. A line and column alone place the cursor.",
    "find: highlight text in a file; null text closes the search.",
    "mark: draw a box around lines with words beside it. send_marks sends all unsent marks, with an optional message, to the agent that waits for them. wipe_unsent_marks removes them.",
    "leave_shown_files: go back from what files_show laid out to the user's own files, putting its files in their stash when keepsFiles is true.",
    "change_settings: text size, calm motion, whether the file list is shown and how wide it is, and which quick gesture puts a file in the stash. To open a folder in the list, use file_list_show.",
    "drawer and finder: open one of their pages, or close with null.",
  ].join("\n"),
  parameters: Schema.Struct({ action: WindowActionSchema }),
  success: Schema.Struct({ done: Schema.Literal(true) }),
  failure: McpToolFailureSchema,
});

export const WINDOW_TOOLS = [WindowLookTool, WindowActTool] as const;

export function createWindowHandlers(client: AuthorityIpcClient) {
  return {
    window_look: () =>
      introduceAgent(client).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: async () => ({ picturePath: await client.call("takeWindowPicture", {}) }),
            catch: toToolFailure,
          }),
        ),
      ),

    window_act: ({ action }: { readonly action: typeof WindowActionSchema.Type }) =>
      introduceAgent(client).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: async () => {
              await client.call("actInWindow", action);
              return { done: true as const };
            },
            catch: toToolFailure,
          }),
        ),
      ),
  };
}
