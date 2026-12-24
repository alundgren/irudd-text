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
    "Do one thing in the irudd-text window, the way the user would by hand. The files laid side by side are the strip; editor_state lists them. Uris are those of files on the strip.",
    "show: bring a file into view, also a picture from disk.",
    "close: take a file off the strip. One with unsaved text needs unsavedText.",
    "keep: stop a file from giving up its place to the next one opened.",
    "change_view: text, both, or preview, for Markdown, HTML and pictures.",
    "move: place a file after another one, or first when after is null.",
    "put_beside: let two files fill the window together; share is the part uri gets.",
    "change_width: half, window or a number of pixels; without width it fits its text.",
    "undo_arranging: take back the last move, resize or close.",
    "overview: show all files at once, or go back to reading.",
    "close_up: let the preview of a Markdown or HTML file, or a picture, fill the window for a while, whatever view the file is in; null uri goes back. zoom (1 to 8) enlarges it further, and middle says which part of what shows at zoom 1 comes to the middle, as x and y from 0 to 1.",
    "move_message_box: move the box that marks and messages are sent from when it covers something. x goes from 0 (left) to 1 (right) and y from 0 (top) to 1 (bottom); it starts at 0.5, 1.",
    "select: select text by 1-based lines and columns, and scroll to it. A line and column alone place the cursor.",
    "find: highlight text in a file; null text closes the search.",
    "mark: draw a box around lines with words beside it. send_marks sends all unsent marks, with an optional message, to the agent that waits for them. wipe_unsent_marks removes them.",
    "leave_shown_strip: go back from a strip shown with strip_show to the user's own, taking its files along when keepsFiles is true.",
    "change_settings: text size, calm motion, and whether the file list is shown and how wide it is. To open a folder in the list, use file_list_show.",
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
