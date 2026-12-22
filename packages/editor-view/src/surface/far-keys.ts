import type { Text } from "@irudd-text/core";
import { wordEndAfter, wordStartBefore } from "../word-boundary.ts";

type GoesTo = (text: Text, offset: number) => number;

export interface FarKey {
  readonly goesTo: GoesTo;
  readonly deletes: boolean;
}

export interface PressedKey {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}

const lineStart: GoesTo = (text, offset) => text.lineAt(offset).from;
const lineEnd: GoesTo = (text, offset) => text.lineAt(offset).to;
const textStart: GoesTo = () => 0;
const textEnd: GoesTo = (text) => text.length;

const moves = (goesTo: GoesTo): FarKey => ({ goesTo, deletes: false });
const deletes = (goesTo: GoesTo): FarKey => ({ goesTo, deletes: true });

const BY_WORD: Readonly<Record<string, FarKey>> = {
  ArrowLeft: moves(wordStartBefore),
  ArrowRight: moves(wordEndAfter),
  Backspace: deletes(wordStartBefore),
  Delete: deletes(wordEndAfter),
};
const TO_TEXT_EDGE: Readonly<Record<string, FarKey>> = {
  Home: moves(textStart),
  End: moves(textEnd),
};
const WITH_CONTROL = { ...BY_WORD, ...TO_TEXT_EDGE };
const WITH_COMMAND: Readonly<Record<string, FarKey>> = {
  ...TO_TEXT_EDGE,
  ArrowLeft: moves(lineStart),
  ArrowRight: moves(lineEnd),
  ArrowUp: moves(textStart),
  ArrowDown: moves(textEnd),
  Backspace: deletes(lineStart),
  Delete: deletes(lineEnd),
};

export function farKeyFor(pressed: PressedKey, isMac: boolean): FarKey | undefined {
  const { key, ctrlKey, metaKey, altKey } = pressed;
  if (!isMac) {
    return ctrlKey && !metaKey && !altKey ? WITH_CONTROL[key] : undefined;
  }
  if (ctrlKey || metaKey === altKey) {
    return undefined;
  }
  return metaKey ? WITH_COMMAND[key] : BY_WORD[key];
}
