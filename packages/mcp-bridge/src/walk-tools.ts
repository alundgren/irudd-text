import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";
import { LooksAtWalkSchema, type AuthorityIpcClient } from "@irudd-text/authority";
import { introduceAgent } from "./desk-tools.ts";
import { McpToolFailureSchema, toToolFailure } from "./tool-failure.ts";

const WalkShowTool = Tool.make("walk_show", {
  description: [
    "Explain code in steps the user goes through at their own pace: how something works, a whole repository, or a pull request. A walk is a JSON file whose name ends with .walk.json. Write it to disk, look at it yourself with walk_look until it is right, and only then show it with this tool, once. The step fills one half of the window, and the real file it is about stands in the other half, scrolled to its lines and lit. Change the file at any time, also with buffer_edit while the user watches: they stay at the same step, and parts of a drawing glide to their new places.",
    "The user goes back and forth, watches values, draws on the page and asks. marks_wait then tells the step they were at. The best answer is often a few new steps right after it.",
    '{"title", "root": folder that file paths start from, relative to the walk, "recorded": {"script", "commit"} only when the values come from a real run, "drawings": {name: {"width", "height", "boxes", "links"}}, "steps": [...]}',
    'A step: {"id": unique, "part": chapter name, "title": what happens here, in a short sentence, "words": Markdown, why and how in a few sentences, "code": {"file", "line", "endLine", "now": the one line it is about, "quote": the text of the lines from line, so they are found again after edits}, "draw": [drawings], "values": {name: any JSON}, "change": {"file", "before", "after"} as pieces of code, "pieces": [{"file", "line", "now", "quote"}] to show code from several places side by side on the page, "calls": [{"name", "file", "line"}] who called whom, outermost first, "small": true for a step only shown when the user asks for every step (not the first), "alone": true for a step without code that takes the whole window}',
    "Links in words: [text](src/file.ts#L10-L20), from root, lights those lines, and [text](#step-ID) goes to a step.",
    "A drawing is one of these, with an optional title. Parts with the same id move between steps, so keep ids and change little at a time.",
    '- shapes: {"width": 640, "height", "boxes": [{"id", "x", "y", "w", "h", "text", "sub", "tone", "look", "picture", "walk"}], "links": [{"from", "to", "text", "tone", "dashed"}]}. A box is a picture and does nothing when clicked, unless it has walk, the path of another .walk.json, which it then opens. Link to code from words instead.',
    '- a named drawing with changes for this step: {"of": name, "change": {id: {parts to change} or null to leave it out}, "boxes": extra, "links": extra}. A link without id is called "FROM to TO".',
    '- who tells whom what, in order: {"lanes": [{"id", "name", "sub"}], "messages": [{"from", "to", "text"}]}. Give each step the messages so far.',
    '- rows of text, for algorithms on text: {"rows": [{"name", "parts": [{"id", "text", "tone"}]}]}',
    '- a tree: {"tree": {"id", "text", "sub", "tone", "children"}}',
    "tone: plain, lit (what this step is about), faint, you (the user), agent, new, gone. look: card, pill, area (behind other boxes), words, picture.",
    "Record real runs rather than making values up. Say one thing in each step, and prefer ten good steps to forty.",
    "Fails with what is wrong in the file when it cannot be played.",
  ].join("\n"),
  parameters: Schema.Struct({
    filePath: Schema.String,
    step: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ uri: Schema.String }),
  failure: McpToolFailureSchema,
});

const WalkLookTool = Tool.make("walk_look", {
  description: [
    "Look at a walk yourself before the user sees it. It is played in a hidden window of the same size as the user's, so nothing opens, moves or changes for them. Use it while you write a walk, and after each change, as often as you like.",
    "Returns for each step the absolute path of a PNG file to open, which shows the step beside its code, and notes on what is wrong with it: text that does not fit in its box, boxes that cover each other, a file or quote that is not found, a step taller than the window. A step without notes can still look bad, so open the pictures too.",
    "It reads what is saved on disk, not unsaved text in the editor. steps picks some of the steps by id; without it all are looked at. notLookedAt lists those there was no time for: ask for them in another call.",
    "Fails with what is wrong in the file when it cannot be played. walk_show describes how to write one.",
  ].join("\n"),
  parameters: Schema.Struct({
    filePath: Schema.String,
    steps: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  success: LooksAtWalkSchema,
  failure: McpToolFailureSchema,
}).annotate(Tool.Readonly, true);

export const WALK_TOOLS = [WalkShowTool, WalkLookTool] as const;

async function showWalk(
  client: AuthorityIpcClient,
  { filePath, step }: { readonly filePath: string; readonly step?: string },
): Promise<{ readonly uri: string }> {
  const { uri } = await client.call("openFile", { path: filePath });
  await client.call("actInWindow", { kind: "walk", uri, step });
  return { uri };
}

export function createWalkHandlers(client: AuthorityIpcClient) {
  return {
    walk_show: (params: { readonly filePath: string; readonly step?: string }) =>
      introduceAgent(client).pipe(
        Effect.andThen(
          Effect.tryPromise({ try: () => showWalk(client, params), catch: toToolFailure }),
        ),
      ),

    walk_look: ({
      filePath,
      steps,
    }: {
      readonly filePath: string;
      readonly steps?: readonly string[];
    }) =>
      introduceAgent(client).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: () => client.call("lookAtWalk", { path: filePath, steps }),
            catch: toToolFailure,
          }),
        ),
      ),
  };
}
