import { isDirty, type DocumentState } from "@irudd-text/core";

const DEFAULT_READ_MAX_BYTES = 64 * 1024;
const MAX_ALLOWED_READ_BYTES = 256 * 1024;

export interface BufferReadResult {
  readonly uri: string;
  readonly loadId: string;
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

function truncateUtf8OnCodePointBoundary(text: string, maxBytes: number): string {
  let bytes = 0;
  let endIndex = 0;
  for (const char of text) {
    const charBytes = Buffer.byteLength(char, "utf8");
    if (bytes + charBytes > maxBytes) {
      break;
    }
    bytes += charBytes;
    endIndex += char.length;
  }
  return text.slice(0, endIndex);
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
      lines.push({
        number: info.number,
        text: truncateUtf8OnCodePointBoundary(info.text, bounds.maxBytes),
      });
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
    loadId: state.loadId,
    rev: state.rev,
    dirty: isDirty(state),
    readOnly: state.readOnly,
    hasDiskConflict: state.diskConflict !== undefined,
    totalLines,
    startLine: bounds.startLine,
    endLine: Math.max(bounds.startLine, lastIncludedLine),
    truncated,
    lines,
  };
}
