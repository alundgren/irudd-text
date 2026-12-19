/**
 * Draft text and document identity primitives.
 *
 * All offsets are UTF-16 code units, matching JavaScript strings, DOM APIs,
 * Chromium EditContext, and TypeScript positions.
 */

export type DocumentScheme = "file" | "untitled" | "git";

export type DocumentUri = `${DocumentScheme}:${string}`;

export type LineEnding = "lf" | "crlf" | "mixed";

export interface LineInfo {
  /** 1-based line number. */
  readonly number: number;
  /** UTF-16 start offset of the line (inclusive). */
  readonly from: number;
  /** UTF-16 end offset of the line excluding its line terminator. */
  readonly to: number;
  /** Line content excluding its line terminator. */
  readonly text: string;
}

export interface TextChange {
  /** UTF-16 start offset in the base document. */
  readonly from: number;
  /** UTF-16 end offset in the base document (>= from). */
  readonly to: number;
  /** Replacement text (empty string for pure deletion). */
  readonly insert: string;
}

export interface Text {
  /** Total length in UTF-16 code units. */
  readonly length: number;
  /** Number of logical lines (always >= 1). */
  readonly lines: number;
  /** Return the full document content as a string. */
  toString(): string;
  /** Return a UTF-16 slice [from, to). */
  slice(from: number, to?: number): string;
  /** Return 1-based line info. */
  line(number: number): LineInfo;
  /** Return the 1-based line containing UTF-16 offset `pos`. */
  lineAt(pos: number): LineInfo;
  /** Return a new Text with `changes` applied. */
  apply(changes: ChangeSet): Text;
}

export interface ChangeSet {
  readonly baseLength: number;
  readonly newLength: number;
  readonly empty: boolean;
  /** Apply this ChangeSet sequentially with `next` (requires this.newLength === next.baseLength). */
  compose(next: ChangeSet): ChangeSet;
  /** Return the inverse ChangeSet relative to the base document `doc`. */
  invert(doc: Text): ChangeSet;
  /**
   * Transform this ChangeSet so it applies after `other` (both sharing `baseLength`).
   * When both insert at the exact same offset, `bias < 0` places `this` first and
   * `bias > 0` places `other` first.
   */
  map(other: ChangeSet, bias?: -1 | 1): ChangeSet;
  /** Map a single UTF-16 position through this ChangeSet. */
  mapPos(pos: number, assoc?: -1 | 1): number;
  /** True if any deletion or insertion overlaps or sits inside [from, to]. */
  touchesRange(from: number, to: number): boolean;
  /** Export normalized non-overlapping replacement spans for serialization or inspection. */
  toChanges(): readonly TextChange[];
}
