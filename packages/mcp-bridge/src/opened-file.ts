import * as Struct from "effect/Struct";
import { OpenFileResultSchema, type AuthorityResult } from "@irudd-text/authority";

export const OpenedFileSchema = OpenFileResultSchema.mapFields(
  Struct.omit(["selection", "snapshot"]),
);

export function withoutSelection({
  selection: _selection,
  snapshot: _snapshot,
  ...file
}: AuthorityResult<"openFile">): typeof OpenedFileSchema.Type {
  return file;
}
