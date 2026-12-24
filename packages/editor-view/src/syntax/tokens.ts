export const TOKEN_KINDS = [
  "keyword",
  "string",
  "comment",
  "number",
  "name",
  "heading",
  "strong",
  "link",
  "tag",
  "attribute",
] as const;

export type TokenKind = (typeof TOKEN_KINDS)[number];

export interface Token {
  readonly from: number;
  readonly to: number;
  readonly kind: TokenKind;
}

export interface TokenizedLine {
  readonly tokens: readonly Token[];
  readonly stateAfter: string;
}

export interface Language {
  readonly name: string;
  readonly tokenizeLine: (line: string, stateBefore: string) => TokenizedLine;
}

export const START_STATE = "";
