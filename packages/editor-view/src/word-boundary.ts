import type { CodeUnits } from "@irudd-text/core";

type LetterKind = "space" | "word" | "sign";

const WORD_LETTER = /[\p{L}\p{N}\p{M}\p{Cs}_]/u;
const SPACE = /\s/;

function kindAt(content: CodeUnits, offset: number): LetterKind {
  const letter = String.fromCharCode(content.charCodeAt(offset));
  if (SPACE.test(letter)) {
    return "space";
  }
  return WORD_LETTER.test(letter) ? "word" : "sign";
}

export function wordStartBefore(content: CodeUnits, offset: number): number {
  let at = offset;
  while (at > 0 && kindAt(content, at - 1) === "space") {
    at--;
  }
  const kind = at > 0 ? kindAt(content, at - 1) : undefined;
  while (at > 0 && kindAt(content, at - 1) === kind) {
    at--;
  }
  return at;
}

export function wordEndAfter(content: CodeUnits, offset: number): number {
  let at = offset;
  while (at < content.length && kindAt(content, at) === "space") {
    at++;
  }
  const kind = at < content.length ? kindAt(content, at) : undefined;
  while (at < content.length && kindAt(content, at) === kind) {
    at++;
  }
  return at;
}
