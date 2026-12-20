export interface TextSpan {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export interface TaggedChar {
  readonly char: string;
  readonly orig: number | undefined;
}

export function tokensOfText(text: string): TaggedChar[] {
  const tokens: TaggedChar[] = [];
  for (let index = 0; index < text.length; index++) {
    tokens.push({ char: text[index]!, orig: index });
  }
  return tokens;
}

export function applySpansToTokens(
  tokens: readonly TaggedChar[],
  spans: readonly TextSpan[],
): TaggedChar[] {
  const next: TaggedChar[] = [];
  let cursor = 0;
  for (const span of spans) {
    for (let index = cursor; index < span.from; index++) {
      next.push(tokens[index]!);
    }
    for (let index = 0; index < span.insert.length; index++) {
      next.push({ char: span.insert[index]!, orig: undefined });
    }
    cursor = span.to;
  }
  for (let index = cursor; index < tokens.length; index++) {
    next.push(tokens[index]!);
  }
  return next;
}

export function buildTokensFromCommits(
  baseText: string,
  commits: readonly (readonly TextSpan[])[],
): TaggedChar[] {
  let tokens = tokensOfText(baseText);
  for (const spans of commits) {
    tokens = applySpansToTokens(tokens, spans);
  }
  return tokens;
}

export function extractSpansFromTokens(
  tokens: readonly TaggedChar[],
  baseLength: number,
): readonly TextSpan[] {
  const spans: TextSpan[] = [];
  let prevOrig = -1;
  let inserted = "";
  for (const token of tokens) {
    if (token.orig === undefined) {
      inserted += token.char;
      continue;
    }
    if (token.orig > prevOrig + 1 || inserted.length > 0) {
      spans.push({ from: prevOrig + 1, to: token.orig, insert: inserted });
      inserted = "";
    }
    prevOrig = token.orig;
  }
  if (baseLength > prevOrig + 1 || inserted.length > 0) {
    spans.push({ from: prevOrig + 1, to: baseLength, insert: inserted });
  }
  return spans;
}

function gapTouchesRange(
  deleteStart: number,
  deleteEnd: number,
  hasInserted: boolean,
  from: number,
  to: number,
): boolean {
  const gapWasModified = deleteEnd > deleteStart || hasInserted;
  return gapWasModified && deleteStart <= to && deleteEnd >= from;
}

export function tokensTouchRange(
  tokens: readonly TaggedChar[],
  baseLength: number,
  from: number,
  to: number,
): boolean {
  let prevOrig = -1;
  let hasInserted = false;
  for (const token of tokens) {
    if (token.orig === undefined) {
      hasInserted = true;
      continue;
    }
    if (gapTouchesRange(prevOrig + 1, token.orig, hasInserted, from, to)) {
      return true;
    }
    prevOrig = token.orig;
    hasInserted = false;
  }
  return gapTouchesRange(prevOrig + 1, baseLength, hasInserted, from, to);
}

function computeNextOrigAfter(
  tokens: readonly TaggedChar[],
  baseLength: number,
): readonly number[] {
  const nextOrigAfter = Array.from<number>({ length: tokens.length });
  let nextOrig = baseLength;
  for (let index = tokens.length - 1; index >= 0; index--) {
    const orig = tokens[index]!.orig;
    if (orig !== undefined) {
      nextOrig = orig;
    }
    nextOrigAfter[index] = nextOrig;
  }
  return nextOrigAfter;
}

function shouldInsertBeforeToken(
  token: TaggedChar,
  gapPos: number,
  basePos: number,
  bias: -1 | 1,
): boolean {
  if (token.orig !== undefined) {
    return basePos <= token.orig;
  }
  return basePos < gapPos || (basePos === gapPos && bias < 0);
}

function pushMappedInsert(
  mapped: { from: number; to: number; insert: string }[],
  offset: number,
  text: string,
): void {
  const last = mapped[mapped.length - 1];
  if (last && last.to === offset) {
    last.insert += text;
    return;
  }
  mapped.push({ from: offset, to: offset, insert: text });
}

function pushMappedDelete(
  mapped: { from: number; to: number; insert: string }[],
  offset: number,
): void {
  const last = mapped[mapped.length - 1];
  if (last && last.to === offset) {
    last.to = offset + 1;
    return;
  }
  mapped.push({ from: offset, to: offset + 1, insert: "" });
}

function origIsInSpan(orig: number | undefined, span: TextSpan | undefined): boolean {
  return orig !== undefined && span !== undefined && orig >= span.from && orig < span.to;
}

export function rebaseSpansOverTokens(
  tokens: readonly TaggedChar[],
  baseLength: number,
  spans: readonly TextSpan[],
  bias: -1 | 1,
): { readonly text: string; readonly mappedSpans: readonly TextSpan[] } {
  const nextOrigAfter = computeNextOrigAfter(tokens, baseLength);
  const insertions = spans.filter((span) => span.insert.length > 0);
  const deletions = spans.filter((span) => span.to > span.from);
  const mapped: { from: number; to: number; insert: string }[] = [];
  let text = "";
  let insertCursor = 0;
  let deleteCursor = 0;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const gapPos = nextOrigAfter[index]!;
    while (
      insertCursor < insertions.length &&
      shouldInsertBeforeToken(token, gapPos, insertions[insertCursor]!.to, bias)
    ) {
      const inserted = insertions[insertCursor]!.insert;
      text += inserted;
      pushMappedInsert(mapped, index, inserted);
      insertCursor++;
    }
    const orig = token.orig;
    if (orig !== undefined) {
      while (deleteCursor < deletions.length && deletions[deleteCursor]!.to <= orig) {
        deleteCursor++;
      }
    }
    if (origIsInSpan(orig, deletions[deleteCursor])) {
      pushMappedDelete(mapped, index);
    } else {
      text += token.char;
    }
  }
  while (insertCursor < insertions.length) {
    const inserted = insertions[insertCursor]!.insert;
    text += inserted;
    pushMappedInsert(mapped, tokens.length, inserted);
    insertCursor++;
  }
  return { text, mappedSpans: mapped };
}

export function applySpansToText(text: string, spans: readonly TextSpan[]): string {
  let result = "";
  let cursor = 0;
  for (const span of spans) {
    result += text.slice(cursor, span.from) + span.insert;
    cursor = span.to;
  }
  return result + text.slice(cursor);
}

export function invertSpans(baseText: string, spans: readonly TextSpan[]): readonly TextSpan[] {
  const inverse: TextSpan[] = [];
  let offsetDelta = 0;
  for (const span of spans) {
    const deleted = baseText.slice(span.from, span.to);
    const from = span.from + offsetDelta;
    const to = from + span.insert.length;
    inverse.push({ from, to, insert: deleted });
    offsetDelta += span.insert.length - (span.to - span.from);
  }
  return inverse;
}

export function minimalSingleSpan(baseText: string, editedText: string): TextSpan {
  const minLength = Math.min(baseText.length, editedText.length);
  let prefix = 0;
  while (prefix < minLength && baseText[prefix] === editedText[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLength - prefix &&
    baseText[baseText.length - 1 - suffix] === editedText[editedText.length - 1 - suffix]
  ) {
    suffix++;
  }
  return {
    from: prefix,
    to: baseText.length - suffix,
    insert: editedText.slice(prefix, editedText.length - suffix),
  };
}
