import * as Schema from "effect/Schema";
import { AuthorityError, AuthorityUnavailableError } from "@irudd-text/authority";

const ConflictRegionSchema = Schema.Struct({
  startLine: Schema.Number,
  endLine: Schema.Number,
  currentText: Schema.String,
  truncated: Schema.optionalKey(Schema.Boolean),
});

export const McpToolFailureSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  currentLoadId: Schema.optionalKey(Schema.String),
  currentRev: Schema.optionalKey(Schema.Number),
  conflictRegion: Schema.optionalKey(ConflictRegionSchema),
});

type McpToolFailure = typeof McpToolFailureSchema.Type;

export function toToolFailure(error: unknown): McpToolFailure {
  if (error instanceof AuthorityUnavailableError || error instanceof AuthorityError) {
    return { code: error.code, message: error.message };
  }
  return {
    code: "authority_error",
    message: error instanceof Error ? error.message : String(error),
  };
}
