import * as Struct from "effect/Struct";
import { OpenFileResultSchema, type AuthorityResult } from "@irudd-text/authority";

export const OpenedFileSchema = OpenFileResultSchema.mapFields(Struct.omit(["selection"]));

export function withoutSelection({
  selection: _selection,
  ...file
}: AuthorityResult<"openFile">): typeof OpenedFileSchema.Type {
  return file;
}
