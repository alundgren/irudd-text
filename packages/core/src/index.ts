export type {
  ChangeSet,
  DocumentScheme,
  DocumentUri,
  LineEnding,
  LineInfo,
  MapBias,
  PositionAssociation,
  Text,
  TextChange,
} from "./text/types.ts";
export { createChangeSet } from "./text/change-set.ts";
export { StringText, detectLineEnding } from "./text/string-text.ts";
