import type { CodeUnits } from "@irudd-text/core";

const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;

export function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= HIGH_SURROGATE_START && codeUnit <= HIGH_SURROGATE_END;
}

export function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= LOW_SURROGATE_START && codeUnit <= LOW_SURROGATE_END;
}

export function codeUnitStepAt(content: CodeUnits, offset: number): number {
  if (
    offset + 1 < content.length &&
    isHighSurrogate(content.charCodeAt(offset)) &&
    isLowSurrogate(content.charCodeAt(offset + 1))
  ) {
    return 2;
  }
  return 1;
}

export function snapToCodePointBoundary(content: CodeUnits, offset: number): number {
  const clamped = Math.max(0, Math.min(content.length, Math.trunc(offset)));
  if (
    clamped > 0 &&
    clamped < content.length &&
    isLowSurrogate(content.charCodeAt(clamped)) &&
    isHighSurrogate(content.charCodeAt(clamped - 1))
  ) {
    return clamped - 1;
  }
  return clamped;
}

export function stepBackwardCodePoint(content: CodeUnits, offset: number): number {
  if (offset <= 0) {
    return 0;
  }
  if (
    offset >= 2 &&
    isLowSurrogate(content.charCodeAt(offset - 1)) &&
    isHighSurrogate(content.charCodeAt(offset - 2))
  ) {
    return offset - 2;
  }
  return offset - 1;
}

export function stepForwardCodePoint(content: CodeUnits, offset: number): number {
  if (offset >= content.length) {
    return content.length;
  }
  return offset + codeUnitStepAt(content, offset);
}
