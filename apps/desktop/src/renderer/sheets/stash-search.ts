import type { DocumentUri } from "@irudd-text/core";

export interface StashSearch {
  readonly words: string;
  readonly pickedUri: DocumentUri | undefined;
}

export const NO_SEARCH: StashSearch = { words: "", pickedUri: undefined };

export type NameOfFile = (uri: DocumentUri) => string;

function wordsIn(text: string): readonly string[] {
  return text.toLowerCase().split(/\s+/).filter(Boolean);
}

export function foundInStash(
  stash: readonly DocumentUri[],
  text: string,
  pathOf: NameOfFile,
): readonly DocumentUri[] {
  const words = wordsIn(text);
  return words.length === 0
    ? stash
    : stash.filter((uri) => {
        const path = pathOf(uri).toLowerCase();
        return words.every((word) => path.includes(word));
      });
}

export function searchFor(
  stash: readonly DocumentUri[],
  text: string,
  pathOf: NameOfFile,
  nameOf: NameOfFile,
): StashSearch {
  const words = wordsIn(text);
  if (words.length === 0) {
    return NO_SEARCH;
  }
  const found = foundInStash(stash, text, pathOf);
  const isNamed = (uri: DocumentUri): boolean => {
    const name = nameOf(uri).toLowerCase();
    return words.every((word) => name.includes(word));
  };
  return { words: text, pickedUri: found.find(isNamed) ?? found[0] };
}
