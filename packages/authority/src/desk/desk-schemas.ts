import * as Schema from "effect/Schema";
import { isDocumentUri } from "../fs/uri.ts";

export const DocumentUriSchema = Schema.String.pipe(
  Schema.refine(isDocumentUri, { message: "Expected a document URI such as file:///folder/a.txt" }),
);

const PointSchema = Schema.Struct({ x: Schema.Number, y: Schema.Number });

const AnchorSchema = Schema.Struct({ from: Schema.Number, to: Schema.Number });

const PlaceSchema = Schema.Struct({
  uri: DocumentUriSchema,
  anchor: AnchorSchema,
  quote: Schema.optional(Schema.String),
});

export const MarkSchema = Schema.Struct({
  markId: Schema.String,
  number: Schema.Number,
  kind: Schema.Literals(["box", "line", "arrow", "text"]),
  space: Schema.Literals(["text", "page"]),
  uri: DocumentUriSchema,
  words: Schema.String,
  points: Schema.Array(PointSchema),
  anchor: Schema.optional(AnchorSchema),
  quote: Schema.optional(Schema.String),
  element: Schema.optional(Schema.String),
  head: Schema.optional(PlaceSchema),
});

export const AnswerSchema = Schema.Struct({
  answerId: Schema.String,
  markId: Schema.optional(Schema.String),
  place: Schema.optional(PlaceSchema),
  text: Schema.String,
  picture: Schema.optional(Schema.String),
});

export const QuestionSchema = Schema.Struct({
  questionId: Schema.String,
  folderId: Schema.NullOr(Schema.String),
  message: Schema.String,
  marks: Schema.Array(MarkSchema),
  picturePaths: Schema.Array(Schema.String),
  askedAtMs: Schema.Number,
  status: Schema.Literals(["waiting", "looking", "answered"]),
  agentName: Schema.optional(Schema.String),
  answers: Schema.Array(AnswerSchema),
});

export const NewQuestionSchema = Schema.Struct({
  folderId: Schema.NullOr(Schema.String),
  message: Schema.String,
  marks: Schema.Array(MarkSchema),
  picturePaths: Schema.Array(Schema.String),
});

export const MarkForAgentSchema = Schema.Struct({
  markId: Schema.String,
  number: Schema.Number,
  kind: Schema.String,
  words: Schema.String,
  filePath: Schema.optional(Schema.String),
  uri: DocumentUriSchema,
  startLine: Schema.optional(Schema.Number),
  endLine: Schema.optional(Schema.Number),
  markedText: Schema.optional(Schema.String),
  element: Schema.optional(Schema.String),
  pointsToFilePath: Schema.optional(Schema.String),
  pointsToLine: Schema.optional(Schema.Number),
});

export const QuestionForAgentSchema = Schema.Struct({
  questionId: Schema.String,
  message: Schema.String,
  marks: Schema.Array(MarkForAgentSchema),
  picturePaths: Schema.Array(Schema.String),
});

export const AnswerFromAgentSchema = Schema.Struct({
  markId: Schema.optional(Schema.String),
  filePath: Schema.optional(Schema.String),
  line: Schema.optional(Schema.Number),
  endLine: Schema.optional(Schema.Number),
  text: Schema.String,
  picture: Schema.optional(Schema.String),
});

export const LineInFileSchema = Schema.Struct({
  filePath: Schema.String,
  line: Schema.optional(Schema.Number),
  endLine: Schema.optional(Schema.Number),
});

export const NewSceneSchema = Schema.Struct({
  title: Schema.String,
  sheets: Schema.Array(
    Schema.Struct({
      filePath: Schema.String,
      line: Schema.optional(Schema.Number),
      endLine: Schema.optional(Schema.Number),
      note: Schema.optional(Schema.String),
    }),
  ),
  pointers: Schema.Array(
    Schema.Struct({
      from: LineInFileSchema,
      to: LineInFileSchema,
      label: Schema.optional(Schema.String),
    }),
  ),
});

export const SceneSchema = Schema.Struct({
  sceneId: Schema.String,
  title: Schema.String,
  agentName: Schema.String,
  offeredAtMs: Schema.Number,
  sheets: Schema.Array(Schema.Struct({ place: PlaceSchema, note: Schema.optional(Schema.String) })),
  pointers: Schema.Array(
    Schema.Struct({ from: PlaceSchema, to: PlaceSchema, label: Schema.optional(Schema.String) }),
  ),
});

export const AgentPresenceSchema = Schema.Struct({
  agents: Schema.Array(Schema.Struct({ name: Schema.String, listening: Schema.Boolean })),
});

export const SheetViewSchema = Schema.Literals(["text", "both", "preview"]);

export const NamedWidthSchema = Schema.Literals(["third", "half", "twoThirds", "window", "fit"]);

export const SheetWidthSchema = Schema.Union([NamedWidthSchema, Schema.Number]);

export const StripSchema = Schema.Struct({
  folderId: Schema.NullOr(Schema.String),
  sheets: Schema.Array(
    Schema.Struct({
      uri: DocumentUriSchema,
      view: SheetViewSchema,
      loose: Schema.Boolean,
      width: Schema.optional(SheetWidthSchema),
    }),
  ),
  activeUri: Schema.optional(DocumentUriSchema),
  zoom: Schema.Number,
  drafts: Schema.Array(MarkSchema),
});

export const WindowSettingsSchema = Schema.Struct({
  textSize: Schema.Number,
  calmMotion: Schema.Boolean,
  filesOpen: Schema.Boolean,
  filesWidth: Schema.optional(Schema.Number),
});

export const FileOfferedByAgentSchema = Schema.Struct({
  uri: DocumentUriSchema,
  agentName: Schema.String,
  line: Schema.optional(Schema.Number),
});

export type Point = typeof PointSchema.Type;
export type Anchor = typeof AnchorSchema.Type;
export type Place = typeof PlaceSchema.Type;
export type Mark = typeof MarkSchema.Type;
export type MarkForAgent = typeof MarkForAgentSchema.Type;
export type Answer = typeof AnswerSchema.Type;
export type AnswerFromAgent = typeof AnswerFromAgentSchema.Type;
export type Question = typeof QuestionSchema.Type;
export type NewQuestion = typeof NewQuestionSchema.Type;
export type QuestionForAgent = typeof QuestionForAgentSchema.Type;
export type LineInFile = typeof LineInFileSchema.Type;
export type NewScene = typeof NewSceneSchema.Type;
export type Scene = typeof SceneSchema.Type;
export type AgentPresence = typeof AgentPresenceSchema.Type;
export type SheetView = typeof SheetViewSchema.Type;
export type NamedWidth = typeof NamedWidthSchema.Type;
export type SheetWidth = typeof SheetWidthSchema.Type;
export type Strip = typeof StripSchema.Type;
export type WindowSettings = typeof WindowSettingsSchema.Type;
export type FileOfferedByAgent = typeof FileOfferedByAgentSchema.Type;
