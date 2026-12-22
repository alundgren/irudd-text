import * as Schema from "effect/Schema";

export const AuthorityErrorCodeSchema = Schema.Literals([
  "buffer_not_open",
  "buffer_still_open",
  "file_not_found",
  "file_access_failed",
  "invalid_search",
  "invalid_target",
  "missing_tool",
  "question_not_found",
]);

export class AuthorityError extends Schema.TaggedError<AuthorityError>()("AuthorityError", {
  code: AuthorityErrorCodeSchema,
  message: Schema.String,
}) {}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === code
  );
}

export function toFileError(error: unknown): AuthorityError {
  if (error instanceof AuthorityError) {
    return error;
  }
  return new AuthorityError({
    code: hasErrorCode(error, "ENOENT") ? "file_not_found" : "file_access_failed",
    message: error instanceof Error ? error.message : String(error),
  });
}
