import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";
import {
  AnswerFromAgentSchema,
  NewSceneSchema,
  QuestionForAgentSchema,
  type AuthorityIpcClient,
} from "@irudd-text/authority";
import { McpToolFailureSchema, toToolFailure } from "./tool-failure.ts";

const MarksReadTool = Tool.make("marks_read", {
  description:
    "Read marks the user sent to this chat: boxes, lines, arrows and words they drew on files in the irudd-text window, with an optional message. The message in the chat names the questionId; without one you get the oldest unread question sent here, or null. Returns each mark's file, 1-based lines, the marked text as it is now (including unsaved edits) and the user's words. picturePaths are pictures of the marked sheets, worth looking at for drawings and previews. Answer with marks_answer.",
  parameters: Schema.Struct({ questionId: Schema.optionalKey(Schema.String) }),
  success: Schema.Struct({ question: Schema.NullOr(QuestionForAgentSchema) }),
  failure: McpToolFailureSchema,
});

const MarksAnswerTool = Tool.make("marks_answer", {
  description:
    "Answer marks from marks_read, beside them in the irudd-text window. The user looks there, not in the chat. Each answer is a short note shown beside the mark given by markId, or beside the lines given by filePath and line when the answer is about another place. Write for a small note: a few sentences, `code` in backticks. picture may hold a standalone SVG drawing when a picture explains it better. To change the files, use buffer_edit; the user sees the edit live, so the note only needs to say what changed and why. Pass isDone false to send a first note while you keep working, and answer again when finished.",
  parameters: Schema.Struct({
    questionId: Schema.String,
    answers: Schema.Array(AnswerFromAgentSchema),
    isDone: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ shown: Schema.Literal(true) }),
  failure: McpToolFailureSchema,
});

const FilesShowTool = Tool.make("files_show", {
  description:
    "Explain something that spans files with a note above each and arrows between lines in them. Use absolute paths and 1-based lines. It shows in the window right away: the first two files side by side, and the others in a stash of their own above them, in the order you choose. The user can go back to their own files or keep yours. Best with two files, at most six, and few pointers.",
  parameters: NewSceneSchema,
  success: Schema.Struct({ sceneId: Schema.String }),
  failure: McpToolFailureSchema,
});

const MarksWipeTool = Tool.make("marks_wipe", {
  description:
    "Remove sent marks and their answers from the window. editor_state lists them as questions. With markIds only those marks go, with answerId only that answer, and otherwise the whole question.",
  parameters: Schema.Struct({
    questionId: Schema.String,
    markIds: Schema.optionalKey(Schema.Array(Schema.String)),
    answerId: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ wiped: Schema.Literal(true) }),
  failure: McpToolFailureSchema,
});

export const DESK_TOOLS = [MarksReadTool, MarksAnswerTool, MarksWipeTool, FilesShowTool] as const;

export function createDeskHandlers(client: AuthorityIpcClient) {
  return {
    marks_read: ({ questionId }: { readonly questionId?: string }) =>
      Effect.tryPromise({
        try: async () => ({ question: await client.call("readQuestion", { questionId }) }),
        catch: toToolFailure,
      }),

    marks_answer: ({
      questionId,
      answers,
      isDone,
    }: {
      readonly questionId: string;
      readonly answers: readonly (typeof AnswerFromAgentSchema.Type)[];
      readonly isDone?: boolean;
    }) =>
      Effect.tryPromise({
        try: async () => {
          await client.call("answerQuestion", { questionId, answers, isDone: isDone ?? true });
          return { shown: true as const };
        },
        catch: toToolFailure,
      }),

    marks_wipe: ({
      questionId,
      markIds,
      answerId,
    }: {
      readonly questionId: string;
      readonly markIds?: readonly string[];
      readonly answerId?: string;
    }) =>
      Effect.tryPromise({
        try: async () => {
          if (answerId !== undefined) {
            await client.call("wipeAnswer", { questionId, answerId });
          }
          if (markIds !== undefined) {
            await client.call("wipeMarks", { questionId, markIds });
          }
          if (answerId === undefined && markIds === undefined) {
            await client.call("wipeQuestion", { questionId });
          }
          return { wiped: true as const };
        },
        catch: toToolFailure,
      }),

    files_show: (scene: typeof NewSceneSchema.Type) =>
      Effect.tryPromise({
        try: async () => ({ sceneId: await client.call("showScene", scene) }),
        catch: toToolFailure,
      }),
  };
}
