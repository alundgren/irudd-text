import type { Text } from "@irudd-text/core";
import type { TextSpan } from "@irudd-text/editor-view";

const MAX_FOUND = 5_000;

export function findInText(text: Text, wanted: string): readonly TextSpan[] {
  if (wanted.length === 0) {
    return [];
  }
  const isCaseSensitive = wanted !== wanted.toLowerCase();
  const needle = isCaseSensitive ? wanted : wanted.toLowerCase();
  const spans: TextSpan[] = [];
  for (let number = 1; number <= text.lines && spans.length < MAX_FOUND; number++) {
    const line = text.line(number);
    const lowered = isCaseSensitive ? line.text : line.text.toLowerCase();
    const searched = lowered.length === line.text.length ? lowered : line.text;
    let at = searched.indexOf(needle);
    while (at !== -1 && spans.length < MAX_FOUND) {
      spans.push({ from: line.from + at, to: line.from + at + needle.length });
      at = searched.indexOf(needle, at + needle.length);
    }
  }
  return spans;
}

export function indexAfter(spans: readonly TextSpan[], offset: number): number {
  const index = spans.findIndex((span) => span.from >= offset);
  return index === -1 ? 0 : index;
}
