import {
  StringText,
  computeMinimalChangeSet,
  normalizeLineEndings,
  type Text,
  type TextChange,
} from "@irudd-text/core";

export type StructuredBufferEdit =
  | {
      readonly kind: "replace";
      readonly text: string;
    }
  | {
      readonly kind: "match";
      readonly oldText: string;
      readonly newText: string;
      readonly occurrence?: number | undefined;
    };

export type EditTranslationResult =
  | { readonly ok: true; readonly changes: readonly TextChange[] }
  | { readonly ok: false; readonly message: string };

function findAllOccurrences(haystack: string, needle: string): readonly number[] {
  const positions: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= haystack.length) {
    const found = haystack.indexOf(needle, searchFrom);
    if (found < 0) {
      break;
    }
    positions.push(found);
    searchFrom = found + Math.max(1, needle.length);
  }
  return positions;
}

interface MatchedEdit {
  readonly from: number;
  readonly to: number;
  readonly changes: readonly TextChange[];
}

function translateMatchEdit(
  baseText: Text,
  edit: Extract<StructuredBufferEdit, { readonly kind: "match" }>,
):
  | { readonly ok: true; readonly match: MatchedEdit }
  | { readonly ok: false; readonly message: string } {
  const normalizedOld = normalizeLineEndings(edit.oldText);
  if (normalizedOld.length === 0) {
    return { ok: false, message: "oldText must not be empty." };
  }
  const positions = findAllOccurrences(baseText.toString(), normalizedOld);
  if (positions.length === 0) {
    return { ok: false, message: "oldText was not found in the target revision." };
  }
  let matchIndex: number;
  if (edit.occurrence === undefined) {
    if (positions.length > 1) {
      return {
        ok: false,
        message: `oldText matched ${positions.length} times; specify a 1-based occurrence or a more specific snippet.`,
      };
    }
    matchIndex = 0;
  } else {
    if (
      !Number.isInteger(edit.occurrence) ||
      edit.occurrence < 1 ||
      edit.occurrence > positions.length
    ) {
      return {
        ok: false,
        message: `occurrence ${edit.occurrence} is out of bounds for ${positions.length} matches.`,
      };
    }
    matchIndex = edit.occurrence - 1;
  }
  const from = positions[matchIndex]!;
  const normalizedNew = normalizeLineEndings(edit.newText);
  const diff = computeMinimalChangeSet(StringText.of(normalizedOld), normalizedNew);
  const changes = diff.toChanges().map((change) => ({
    from: from + change.from,
    to: from + change.to,
    insert: change.insert,
  }));
  return {
    ok: true,
    match: {
      from,
      to: from + normalizedOld.length,
      changes,
    },
  };
}

export function translateStructuredEdits(
  baseText: Text,
  edits: readonly StructuredBufferEdit[],
): EditTranslationResult {
  if (edits.length === 0) {
    return { ok: false, message: "At least one edit is required." };
  }
  if (edits.some((edit) => edit.kind === "replace")) {
    if (edits.length > 1) {
      return { ok: false, message: "A replace edit must be the only edit in a request." };
    }
    const replaceEdit = edits[0] as Extract<StructuredBufferEdit, { readonly kind: "replace" }>;
    const normalized = normalizeLineEndings(replaceEdit.text);
    const diff = computeMinimalChangeSet(baseText, normalized);
    return { ok: true, changes: diff.toChanges() };
  }
  const matched: MatchedEdit[] = [];
  for (const edit of edits) {
    const translated = translateMatchEdit(
      baseText,
      edit as Extract<StructuredBufferEdit, { readonly kind: "match" }>,
    );
    if (!translated.ok) {
      return translated;
    }
    matched.push(translated.match);
  }
  const sorted = [...matched].sort((left, right) => left.from - right.from || left.to - right.to);
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index]!.from < sorted[index - 1]!.to) {
      return { ok: false, message: "Edits in a single request must not overlap." };
    }
  }
  return { ok: true, changes: sorted.flatMap((entry) => entry.changes) };
}
