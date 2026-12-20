import type { DocumentState, Text, TextChange } from "@irudd-text/core";

const DEFAULT_READ_MAX_BYTES = 64 * 1024;
const MAX_ALLOWED_READ_BYTES = 256 * 1024;

export type StructuredBufferEdit =
  | {
      readonly kind: "lines";
      readonly startLine: number;
      readonly endLine: number;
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

function translateLineEdit(
  baseText: Text,
  edit: Extract<StructuredBufferEdit, { readonly kind: "lines" }>,
):
  | { readonly ok: true; readonly change: TextChange }
  | { readonly ok: false; readonly message: string } {
  if (
    !Number.isInteger(edit.startLine) ||
    !Number.isInteger(edit.endLine) ||
    edit.startLine < 1 ||
    edit.endLine < edit.startLine ||
    edit.endLine > baseText.lines
  ) {
    return {
      ok: false,
      message: `Line range ${edit.startLine}..${edit.endLine} is out of bounds (1..${baseText.lines}).`,
    };
  }
  const from = baseText.line(edit.startLine).from;
  const to = baseText.line(edit.endLine).to;
  return {
    ok: true,
    change: {
      from,
      to,
      insert: edit.text.replace(/\r\n/g, "\n"),
    },
  };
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
  const normalizedOld = edit.oldText.replace(/\r\n/g, "\n");
  if (normalizedOld.length === 0) {
    return { ok: false, message: "oldText must not be empty." };
  }
  const positions = findAllOccurrences(baseText.toString(), normalizedOld);
  if (positions.length === 0) {
    return { ok: false, message: "oldText was not found in the target revision." };
  }
  if (edit.occurrence === undefined) {
    if (positions.length > 1) {
      return {
        ok: false,
        message: `oldText matched ${positions.length} times; specify a 1-based occurrence or a more specific snippet.`,
      };
    }
    const from = positions[0]!;
    return {
      ok: true,
      change: {
        from,
        to: from + normalizedOld.length,
        insert: edit.newText.replace(/\r\n/g, "\n"),
      },
    };
  }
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
  const from = positions[edit.occurrence - 1]!;
  return {
    ok: true,
    change: {
      from,
      to: from + normalizedOld.length,
      insert: edit.newText.replace(/\r\n/g, "\n"),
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
  const changes: TextChange[] = [];
  for (const edit of edits) {
    const translated =
      edit.kind === "lines"
        ? translateLineEdit(baseText, edit)
        : translateMatchEdit(baseText, edit);
    if (!translated.ok) {
      return translated;
    }
    changes.push(translated.change);
  }
  const sorted = [...changes].sort((left, right) => left.from - right.from || left.to - right.to);
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index]!.from < sorted[index - 1]!.to) {
      return { ok: false, message: "Edits in a single request must not overlap." };
    }
  }
  return { ok: true, changes: sorted };
}

export interface BufferReadResult {
  readonly uri: string;
  readonly rev: number;
  readonly dirty: boolean;
  readonly readOnly: boolean;
  readonly hasDiskConflict: boolean;
  readonly totalLines: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly truncated: boolean;
  readonly lines: readonly { readonly number: number; readonly text: string }[];
}

function resolveReadBounds(
  totalLines: number,
  options?: {
    readonly startLine?: number | undefined;
    readonly endLine?: number | undefined;
    readonly maxBytes?: number | undefined;
  },
): { readonly startLine: number; readonly endLine: number; readonly maxBytes: number } {
  const requestedStart = options?.startLine ?? 1;
  if (!Number.isInteger(requestedStart) || requestedStart < 1 || requestedStart > totalLines) {
    throw new RangeError(`startLine ${requestedStart} is out of bounds (1..${totalLines}).`);
  }
  const rawEnd = options?.endLine ?? totalLines;
  if (!Number.isInteger(rawEnd) || rawEnd < requestedStart) {
    throw new RangeError(`endLine ${rawEnd} must be an integer >= startLine (${requestedStart}).`);
  }
  const maxBytes = Math.max(
    1_024,
    Math.min(MAX_ALLOWED_READ_BYTES, Math.trunc(options?.maxBytes ?? DEFAULT_READ_MAX_BYTES)),
  );
  return {
    startLine: requestedStart,
    endLine: Math.min(totalLines, rawEnd),
    maxBytes,
  };
}

export function formatBufferRead(
  state: DocumentState,
  options?: {
    readonly startLine?: number | undefined;
    readonly endLine?: number | undefined;
    readonly maxBytes?: number | undefined;
  },
): BufferReadResult {
  const totalLines = state.text.lines;
  const bounds = resolveReadBounds(totalLines, options);

  const lines: { readonly number: number; readonly text: string }[] = [];
  let bytesUsed = 0;
  let truncated = false;
  let lastIncludedLine = bounds.startLine - 1;

  for (let lineNumber = bounds.startLine; lineNumber <= bounds.endLine; lineNumber++) {
    const info = state.text.line(lineNumber);
    const lineBytes = Buffer.byteLength(info.text, "utf8") + 1;
    if (lines.length > 0 && bytesUsed + lineBytes > bounds.maxBytes) {
      truncated = true;
      break;
    }
    if (lines.length === 0 && lineBytes > bounds.maxBytes) {
      const sliced = Buffer.from(info.text, "utf8").subarray(0, bounds.maxBytes).toString("utf8");
      lines.push({ number: info.number, text: sliced });
      lastIncludedLine = info.number;
      truncated = true;
      break;
    }
    lines.push({ number: info.number, text: info.text });
    bytesUsed += lineBytes;
    lastIncludedLine = info.number;
  }

  return {
    uri: state.uri,
    rev: state.rev,
    dirty: state.dirty,
    readOnly: state.readOnly,
    hasDiskConflict: state.diskConflict !== undefined,
    totalLines,
    startLine: bounds.startLine,
    endLine: Math.max(bounds.startLine, lastIncludedLine),
    truncated,
    lines,
  };
}
