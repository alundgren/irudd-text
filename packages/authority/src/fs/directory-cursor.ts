import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AuthorityError } from "../authority-error.ts";

const DirectoryCursorSchema = Schema.Struct({
  listingId: Schema.String,
  isDirectory: Schema.Boolean,
  name: Schema.String,
});

export type DirectoryCursor = typeof DirectoryCursorSchema.Type;

const decodeCursorFields = Schema.decodeUnknownOption(DirectoryCursorSchema);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function encodeDirectoryCursor(cursor: DirectoryCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeDirectoryCursor(encoded: string): DirectoryCursor {
  const cursor = decodeCursorFields(parseJson(Buffer.from(encoded, "base64url").toString("utf8")));
  if (Option.isNone(cursor)) {
    throw new AuthorityError({
      code: "invalid_cursor",
      message: "cursor must be a nextCursor returned by an earlier read of this directory.",
    });
  }
  return cursor.value;
}
