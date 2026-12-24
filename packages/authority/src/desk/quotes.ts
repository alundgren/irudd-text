import {
  anchorForLines,
  linesOfAnchor,
  type Anchor,
  type MovePlace,
  type Text,
} from "@irudd-text/core";

const MAX_QUOTE_LENGTH = 200;

export function quoteAt(text: Text, anchor: Anchor): string {
  const { startLine, endLine } = linesOfAnchor(text, anchor);
  for (let number = startLine; number <= endLine; number++) {
    const line = text.line(number).text.trim();
    if (line.length > 0) {
      return line.slice(0, MAX_QUOTE_LENGTH);
    }
  }
  return "";
}

function anchorNearQuote(text: Text, anchor: Anchor, quote: string): Anchor {
  const { startLine, endLine } = linesOfAnchor(text, anchor);
  if (quote.length === 0 || quoteAt(text, anchor) === quote) {
    return anchorForLines(text, startLine, endLine);
  }
  for (let distance = 0; distance < text.lines; distance++) {
    for (const candidate of [startLine - distance, startLine + distance]) {
      const isInText = candidate >= 1 && candidate <= text.lines;
      if (isInText && text.line(candidate).text.trim().slice(0, MAX_QUOTE_LENGTH) === quote) {
        return anchorForLines(text, candidate, candidate + (endLine - startLine));
      }
    }
  }
  return anchorForLines(text, startLine, endLine);
}

export function findAgainIn(uri: string, text: Text): MovePlace {
  return (place) =>
    place.uri === uri
      ? { ...place, anchor: anchorNearQuote(text, place.anchor, place.quote ?? "") }
      : place;
}
