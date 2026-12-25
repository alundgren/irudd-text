import * as Schema from "effect/Schema";
import {
  DocumentUriSchema,
  LineNumberSchema,
  SheetViewSchema,
  WindowSettingsSchema,
} from "../desk/desk-schemas.ts";

const onSheet = { uri: DocumentUriSchema };

export const DrawerPageSchema = Schema.Literals([
  "agent",
  "unsaved",
  "folders",
  "settings",
  "keys",
]);

export const FinderPageSchema = Schema.Literals(["files", "text"]);

const PartSchema = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

const PartOfWholeSchema = Schema.Struct({ x: PartSchema, y: PartSchema });

export const WindowActionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("show"),
    ...onSheet,
    at: Schema.optional(Schema.Literals(["left", "full", "right"])),
  }),
  Schema.Struct({
    kind: Schema.Literal("close"),
    ...onSheet,
    unsavedText: Schema.optional(Schema.Literals(["save", "throw_away"])),
  }),
  Schema.Struct({ kind: Schema.Literal("change_view"), ...onSheet, view: SheetViewSchema }),
  Schema.Struct({
    kind: Schema.Literal("share_window"),
    leftPart: Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 0.9 })),
  }),
  Schema.Struct({ kind: Schema.Literal("put_away"), ...onSheet }),
  Schema.Struct({
    kind: Schema.Literal("move_in_stash"),
    ...onSheet,
    after: Schema.NullOr(DocumentUriSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("walk"),
    ...onSheet,
    step: Schema.optional(Schema.String),
    everyStep: Schema.optional(Schema.Boolean),
    watch: Schema.optional(Schema.String),
    stopWatching: Schema.optional(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literal("undo_arranging") }),
  Schema.Struct({
    kind: Schema.Literal("stash"),
    isOpen: Schema.Boolean,
    words: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("close_up"),
    uri: Schema.NullOr(DocumentUriSchema),
    zoom: Schema.optional(Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
    middle: Schema.optional(PartOfWholeSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("move_message_box"), to: PartOfWholeSchema }),
  Schema.Struct({
    kind: Schema.Literal("select"),
    ...onSheet,
    line: LineNumberSchema,
    column: Schema.optional(LineNumberSchema),
    endLine: Schema.optional(LineNumberSchema),
    endColumn: Schema.optional(LineNumberSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("find"),
    ...onSheet,
    text: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("mark"),
    ...onSheet,
    line: LineNumberSchema,
    endLine: Schema.optional(LineNumberSchema),
    words: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("send_marks"), message: Schema.optional(Schema.String) }),
  Schema.Struct({ kind: Schema.Literal("wipe_unsent_marks") }),
  Schema.Struct({ kind: Schema.Literal("leave_shown_files"), keepsFiles: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal("change_settings"),
    settings: WindowSettingsSchema.mapFields((fields) => ({
      textSize: Schema.optional(fields.textSize),
      calmMotion: Schema.optional(fields.calmMotion),
      filesOpen: Schema.optional(fields.filesOpen),
      filesWidth: fields.filesWidth,
      stashGesture: fields.stashGesture,
    })),
  }),
  Schema.Struct({ kind: Schema.Literal("drawer"), page: Schema.NullOr(DrawerPageSchema) }),
  Schema.Struct({ kind: Schema.Literal("finder"), page: Schema.NullOr(FinderPageSchema) }),
]);

const PlaceInFileListSchema = Schema.Struct({
  uri: DocumentUriSchema,
  kind: Schema.Literals(["file", "open_folder", "closed_folder"]),
});

const WalkToLookAtSchema = Schema.Struct({
  uri: DocumentUriSchema,
  steps: Schema.optional(Schema.Array(Schema.String)),
});

export const LooksAtWalkSchema = Schema.Struct({
  looks: Schema.Array(
    Schema.Struct({
      step: Schema.String,
      picturePath: Schema.String,
      notes: Schema.Array(Schema.String),
    }),
  ),
  notLookedAt: Schema.Array(Schema.String),
});

const WindowRequestSchema = Schema.Union([
  WindowActionSchema,
  Schema.Struct({ kind: Schema.Literal("look_at_walk"), walk: WalkToLookAtSchema }),
  Schema.Struct({ kind: Schema.Literal("show_in_file_list"), place: PlaceInFileListSchema }),
  Schema.Struct({ kind: Schema.Literal("take_picture") }),
]);

export const WindowOutcomeSchema = Schema.Struct({
  problem: Schema.optional(Schema.String),
  picturePath: Schema.optional(Schema.String),
  looksAtWalk: Schema.optional(LooksAtWalkSchema),
});

export type DrawerPage = typeof DrawerPageSchema.Type;
export type FinderPage = typeof FinderPageSchema.Type;
export type PlaceInFileList = typeof PlaceInFileListSchema.Type;
export type WalkToLookAt = typeof WalkToLookAtSchema.Type;
export type LooksAtWalk = typeof LooksAtWalkSchema.Type;
export type LookAtStep = LooksAtWalk["looks"][number];
export type WindowAction = typeof WindowActionSchema.Type;
export type WindowRequest = typeof WindowRequestSchema.Type;
export type WindowOutcome = typeof WindowOutcomeSchema.Type;
