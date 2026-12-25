import * as Schema from "effect/Schema";
import {
  DocumentUriSchema,
  LineNumberSchema,
  SheetViewSchema,
  WindowSettingsSchema,
} from "../desk/desk-schemas.ts";

const onSheet = { uri: DocumentUriSchema };

export const MIN_PICTURE_MAX_WIDTH = 100;
export const DEFAULT_PICTURE_MAX_WIDTH = 1_600;
export const MAX_PICTURE_MAX_WIDTH = 3_840;

export const PictureRegionSchema = Schema.Literals([
  "window",
  "sheet",
  "editor",
  "preview",
  "file_list",
]);

export const PictureMaxWidthSchema = Schema.Int.check(
  Schema.isBetween({ minimum: MIN_PICTURE_MAX_WIDTH, maximum: MAX_PICTURE_MAX_WIDTH }),
);

export const WindowPictureOptionsSchema = Schema.Struct({
  region: Schema.optional(PictureRegionSchema),
  uri: Schema.optional(DocumentUriSchema),
  maxWidth: Schema.optional(PictureMaxWidthSchema),
});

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

const WindowRequestSchema = Schema.Union([
  WindowActionSchema,
  Schema.Struct({ kind: Schema.Literal("show_in_file_list"), place: PlaceInFileListSchema }),
  Schema.Struct({
    kind: Schema.Literal("take_picture"),
    ...WindowPictureOptionsSchema.fields,
  }),
]);

export const WindowOutcomeSchema = Schema.Struct({
  problem: Schema.optional(Schema.String),
  picturePath: Schema.optional(Schema.String),
});

export type DrawerPage = typeof DrawerPageSchema.Type;
export type FinderPage = typeof FinderPageSchema.Type;
export type PictureRegion = typeof PictureRegionSchema.Type;
export type PlaceInFileList = typeof PlaceInFileListSchema.Type;
export type WindowAction = typeof WindowActionSchema.Type;
export type WindowOutcome = typeof WindowOutcomeSchema.Type;
export type WindowPictureOptions = typeof WindowPictureOptionsSchema.Type;
export type WindowRequest = typeof WindowRequestSchema.Type;
