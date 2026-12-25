import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { McpSchema, Tool } from "effect/ai";
import {
  AnswerFromAgentSchema,
  LONGEST_WAIT_MS,
  NewSceneSchema,
  QuestionForAgentSchema,
  type AuthorityIpcClient,
} from "@irudd-text/authority";
import { McpToolFailureSchema, toToolFailure } from "./tool-failure.ts";

const DEFAULT_WAIT_SECONDS = 50;
const MAX_WAIT_SECONDS = 600;
const MS_PER_SECOND = 1_000;

const MarksWaitTool = Tool.make("marks_wait", {
  description:
    "Wait for the user to send marks: boxes, lines, arrows and words they drew on files in the irudd-text window, with an optional message. Returns the question with each mark's file, 1-based lines, the marked text as it is now (including unsaved edits) and the user's words. picturePaths are pictures of the marked sheets, worth looking at for drawings and previews. about says which walk and step the user was at, with its values: answer by adding steps to that walk right after it, or beside lines of code. Returns question null when nothing arrived in time; call it again to keep listening. While you are in this call the window tells the user you are listening, so call it whenever the user asks you to watch, listen or look at their marks, and again after each answer.",
  parameters: Schema.Struct({
    waitSeconds: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_WAIT_SECONDS })),
    ),
  }),
  success: Schema.Struct({ question: Schema.NullOr(QuestionForAgentSchema) }),
  failure: McpToolFailureSchema,
});

const MarksAnswerTool = Tool.make("marks_answer", {
  description:
    "Answer marks from marks_wait. Each answer is a short note shown beside the mark given by markId, or beside the lines given by filePath and line when the answer is about another place. Write for a small note: a few sentences, `code` in backticks. picture may hold a standalone SVG drawing when a picture explains it better. To change the files, use buffer_edit; the user sees the edit live, so the note only needs to say what changed and why. Pass isDone false to send a first note while you keep working, and answer again when finished.",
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

export const DESK_TOOLS = [MarksWaitTool, MarksAnswerTool, MarksWipeTool, FilesShowTool] as const;

export function introduceAgent(client: AuthorityIpcClient): Effect.Effect<void> {
  return Effect.gen(function* () {
    const mcpClient = yield* Effect.serviceOption(McpSchema.McpServerClient);
    if (Option.isSome(mcpClient)) {
      const { title, name } = mcpClient.value.clientInfo;
      yield* Effect.tryPromise(() => client.call("introduceAgent", { name: title ?? name }));
    }
  }).pipe(Effect.ignore);
}

async function waitForQuestion(
  client: AuthorityIpcClient,
  waitSeconds: number,
  signal: AbortSignal,
): Promise<{ readonly question: typeof QuestionForAgentSchema.Type | null }> {
  const stopAtMs = Date.now() + waitSeconds * MS_PER_SECOND;
  for (;;) {
    const waitMs = Math.max(0, Math.min(LONGEST_WAIT_MS, stopAtMs - Date.now()));
    const question = await client.call("takeQuestion", { waitMs });
    if (question && signal.aborted) {
      await client.call("askAgain", { questionId: question.questionId });
      return { question: null };
    }
    if (question || signal.aborted || Date.now() >= stopAtMs) {
      return { question };
    }
  }
}

export function createDeskHandlers(client: AuthorityIpcClient) {
  return {
    marks_wait: ({ waitSeconds }: { readonly waitSeconds?: number }) =>
      introduceAgent(client).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: (signal) => waitForQuestion(client, waitSeconds ?? DEFAULT_WAIT_SECONDS, signal),
            catch: toToolFailure,
          }),
        ),
      ),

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
      introduceAgent(client).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: async () => ({ sceneId: await client.call("showScene", scene) }),
            catch: toToolFailure,
          }),
        ),
      ),
  };
}
