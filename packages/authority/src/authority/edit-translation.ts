import type { Text, TextChange } from "@irudd-text/core";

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

function normalizeLineEndings(value: string): string {
  return value.includes("\r") ? value.replace(/\r\n?/g, "\n") : value;
}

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

function translateMatchEdit(
  baseText: Text,
  edit: Extract<StructuredBufferEdit, { readonly kind: "match" }>,
):
  | { readonly ok: true; readonly change: TextChange }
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
  return {
    ok: true,
    change: {
      from,
      to: from + normalizedOld.length,
      insert: normalizeLineEndings(edit.newText),
    },
  };
}

function changesOverlapInBatch(previous: TextChange, next: TextChange): boolean {
  if (next.from < previous.to) {
    return true;
  }
  return previous.from === previous.to && next.from === next.to && next.from === previous.from;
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
    return {
      ok: true,
      changes: [{ from: 0, to: baseText.length, insert: normalizeLineEndings(replaceEdit.text) }],
    };
  }
  const changes: TextChange[] = [];
  for (const edit of edits) {
    const translated = translateMatchEdit(
      baseText,
      edit as Extract<StructuredBufferEdit, { readonly kind: "match" }>,
    );
    if (!translated.ok) {
      return translated;
    }
    changes.push(translated.change);
  }
  const sorted = [...changes].sort((left, right) => left.from - right.from || left.to - right.to);
  for (let index = 1; index < sorted.length; index++) {
    if (changesOverlapInBatch(sorted[index - 1]!, sorted[index]!)) {
      return { ok: false, message: "Edits in a single request must not overlap." };
    }
  }
  return { ok: true, changes: sorted };
}
