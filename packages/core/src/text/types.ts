export type DocumentScheme = "file" | "untitled" | "git";

export type DocumentUri = `${DocumentScheme}:${string}`;

export type LineEnding = "lf" | "crlf" | "cr" | "mixed";

export type SaveLineEnding = "lf" | "crlf";

export type MapBias = -1 | 1;

export type PositionAssociation = -1 | 1;

export interface LineInfo {
  readonly number: number;
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

export interface TextChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export interface CodeUnits {
  readonly length: number;
  charCodeAt(offset: number): number;
}

export interface Text extends CodeUnits {
  readonly lines: number;
  toString(): string;
  slice(from: number, to?: number): string;
  line(lineNumber: number): LineInfo;
  lineAt(offset: number): LineInfo;
  equals(other: Text): boolean;
  apply(changeSet: ChangeSet): Text;
}

export interface ChangeSet {
  readonly baseLength: number;
  readonly newLength: number;
  readonly empty: boolean;
  compose(next: ChangeSet): ChangeSet;
  invert(baseDocument: Text): ChangeSet;
  map(other: ChangeSet, bias?: MapBias): ChangeSet;
  mapPos(offset: number, association?: PositionAssociation): number;
  touchesRange(from: number, to: number): boolean;
  toChanges(): readonly TextChange[];
}
