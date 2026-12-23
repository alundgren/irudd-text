import crypto from "node:crypto";
import * as Schema from "effect/Schema";
import { AuthorityError } from "../authority-error.ts";
import {
  DocumentUriSchema,
  LineNumberSchema,
  SheetViewSchema,
  SheetWidthSchema,
  WindowSettingsSchema,
} from "./desk-schemas.ts";

const LONGEST_ACTION_MS = 8_000;

const onSheet = { uri: DocumentUriSchema };

export const DrawerPageSchema = Schema.Literals([
  "agent",
  "unsaved",
  "folders",
  "settings",
  "keys",
]);

export const FinderPageSchema = Schema.Literals(["files", "text"]);

export const WindowActionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("show"), ...onSheet }),
  Schema.Struct({
    kind: Schema.Literal("close"),
    ...onSheet,
    unsavedText: Schema.optional(Schema.Literals(["save", "throw_away"])),
  }),
  Schema.Struct({ kind: Schema.Literal("keep"), ...onSheet }),
  Schema.Struct({ kind: Schema.Literal("change_view"), ...onSheet, view: SheetViewSchema }),
  Schema.Struct({
    kind: Schema.Literal("move"),
    ...onSheet,
    after: Schema.NullOr(DocumentUriSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("put_beside"),
    ...onSheet,
    beside: DocumentUriSchema,
    side: Schema.Literals(["left", "right"]),
    share: Schema.optional(Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 0.9 }))),
  }),
  Schema.Struct({
    kind: Schema.Literal("change_width"),
    ...onSheet,
    width: Schema.optional(SheetWidthSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("undo_arranging") }),
  Schema.Struct({ kind: Schema.Literal("overview"), isShown: Schema.Boolean }),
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
  Schema.Struct({ kind: Schema.Literal("leave_shown_strip"), keepsFiles: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal("change_settings"),
    settings: WindowSettingsSchema.mapFields((fields) => ({
      textSize: Schema.optional(fields.textSize),
      calmMotion: Schema.optional(fields.calmMotion),
      filesOpen: Schema.optional(fields.filesOpen),
      filesWidth: fields.filesWidth,
    })),
  }),
  Schema.Struct({ kind: Schema.Literal("drawer"), page: Schema.NullOr(DrawerPageSchema) }),
  Schema.Struct({ kind: Schema.Literal("finder"), page: Schema.NullOr(FinderPageSchema) }),
]);

const PlaceInFileListSchema = Schema.Struct({ uri: DocumentUriSchema, isFolder: Schema.Boolean });

const WindowRequestSchema = Schema.Union([
  WindowActionSchema,
  Schema.Struct({ kind: Schema.Literal("show_in_file_list"), place: PlaceInFileListSchema }),
  Schema.Struct({ kind: Schema.Literal("take_picture") }),
]);

export const WindowOutcomeSchema = Schema.Struct({
  problem: Schema.optional(Schema.String),
  picturePath: Schema.optional(Schema.String),
});

export type DrawerPage = typeof DrawerPageSchema.Type;
export type FinderPage = typeof FinderPageSchema.Type;
export type PlaceInFileList = typeof PlaceInFileListSchema.Type;
export type WindowAction = typeof WindowActionSchema.Type;
export type WindowRequest = typeof WindowRequestSchema.Type;
export type WindowOutcome = typeof WindowOutcomeSchema.Type;

interface Waiting {
  readonly finish: (outcome: WindowOutcome) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class WindowRequests {
  private readonly waiting = new Map<string, Waiting>();
  private readonly send: (requestId: string, request: WindowRequest) => void;

  constructor(send: (requestId: string, request: WindowRequest) => void) {
    this.send = send;
  }

  async ask(request: WindowRequest): Promise<WindowOutcome> {
    const requestId = crypto.randomUUID();
    const outcome = await new Promise<WindowOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.finish(requestId, { problem: "The window did not answer in time." });
      }, LONGEST_ACTION_MS);
      this.waiting.set(requestId, { finish: resolve, timer });
      this.send(requestId, request);
    });
    if (outcome.problem !== undefined) {
      throw new AuthorityError({ code: "window_refused", message: outcome.problem });
    }
    return outcome;
  }

  finish(requestId: string, outcome: WindowOutcome): void {
    const waiting = this.waiting.get(requestId);
    if (waiting) {
      this.waiting.delete(requestId);
      clearTimeout(waiting.timer);
      waiting.finish(outcome);
    }
  }

  close(): void {
    for (const requestId of this.waiting.keys()) {
      this.finish(requestId, { problem: "The window was closed." });
    }
  }
}
