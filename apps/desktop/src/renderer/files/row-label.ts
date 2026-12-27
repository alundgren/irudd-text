import type { EntryRow } from "./tree-rows.ts";

const PATH_SEPARATOR = "/";
const LONGEST_EXTENSION_GRAPHEMES = 16;
const STEM_TAIL_GRAPHEMES = 3;
const MIN_EXTENSIONLESS_SPLIT_GRAPHEMES = 14;
const EXTENSIONLESS_START_SHARE = 0.65;
const LONGEST_EXTENSIONLESS_END_GRAPHEMES = 8;
const RIGHT_TO_LEFT_TEXT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\u200F\u202B\u202E\u2067]/u;
const COMPOUND_EXTENSION_PREFIX = /^\p{Alphabetic}{1,8}$/u;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export interface SplitLabel {
  readonly start: string;
  readonly end: string;
}

function dotGraphemeIndices(graphemes: readonly Intl.SegmentData[]): readonly number[] {
  const indices: number[] = [];
  for (let index = 1; index < graphemes.length; index++) {
    if (graphemes[index]!.segment === ".") {
      indices.push(index);
    }
  }
  return indices;
}

function splitWithoutExtension(
  fileName: string,
  graphemes: readonly Intl.SegmentData[],
): SplitLabel {
  if (graphemes.length < MIN_EXTENSIONLESS_SPLIT_GRAPHEMES) {
    return { start: fileName, end: "" };
  }
  const splitGrapheme = Math.max(
    Math.ceil(graphemes.length * EXTENSIONLESS_START_SHARE),
    graphemes.length - LONGEST_EXTENSIONLESS_END_GRAPHEMES,
  );
  const splitOffset = graphemes[splitGrapheme]?.index;
  if (splitOffset === undefined || splitOffset <= 0 || splitOffset >= fileName.length) {
    return { start: fileName, end: "" };
  }
  return { start: fileName.slice(0, splitOffset), end: fileName.slice(splitOffset) };
}

function extensionStartGrapheme(
  fileName: string,
  graphemes: readonly Intl.SegmentData[],
  dots: readonly number[],
): number | undefined {
  const lastDotIndex = dots.at(-1);
  if (lastDotIndex === undefined || lastDotIndex >= graphemes.length - 1) {
    return undefined;
  }
  const previousDotIndex = dots.at(-2);
  if (previousDotIndex !== undefined) {
    const betweenStart = graphemes[previousDotIndex]!.index + 1;
    const betweenEnd = graphemes[lastDotIndex]!.index;
    if (COMPOUND_EXTENSION_PREFIX.test(fileName.slice(betweenStart, betweenEnd))) {
      return previousDotIndex;
    }
  }
  return lastDotIndex;
}

export function splitFileName(fileName: string): SplitLabel {
  const unsplit = { start: fileName, end: "" };
  if (RIGHT_TO_LEFT_TEXT.test(fileName)) {
    return unsplit;
  }
  const graphemes = [...GRAPHEMES.segment(fileName)];
  const dots = dotGraphemeIndices(graphemes);
  const extStart = extensionStartGrapheme(fileName, graphemes, dots);
  if (extStart === undefined) {
    return splitWithoutExtension(fileName, graphemes);
  }
  const extensionLength = graphemes.length - extStart;
  if (extensionLength > LONGEST_EXTENSION_GRAPHEMES) {
    return splitWithoutExtension(fileName, graphemes);
  }
  const minLeadingGraphemes = Math.max(2, Math.floor(graphemes.length / 2));
  const withStemTail = Math.max(1, extStart - STEM_TAIL_GRAPHEMES);
  const splitGrapheme = Math.max(withStemTail, Math.min(extStart, minLeadingGraphemes));
  const splitOffset = graphemes[splitGrapheme]!.index;
  return { start: fileName.slice(0, splitOffset), end: fileName.slice(splitOffset) };
}

function splitFolderName(folderName: string): SplitLabel {
  return RIGHT_TO_LEFT_TEXT.test(folderName)
    ? { start: folderName, end: "" }
    : splitWithoutExtension(folderName, [...GRAPHEMES.segment(folderName)]);
}

export function splitJoinedDirectories(names: readonly string[]): SplitLabel {
  const joinedPath = names.join(PATH_SEPARATOR);
  const lastName = names.at(-1) ?? "";
  if (names.length < 2) {
    return splitFolderName(lastName);
  }
  if (RIGHT_TO_LEFT_TEXT.test(joinedPath)) {
    return { start: joinedPath, end: "" };
  }
  return { start: joinedPath.slice(0, joinedPath.length - lastName.length), end: lastName };
}

function createPart(className: string, text: string): HTMLSpanElement {
  const part = document.createElement("span");
  part.className = className;
  part.textContent = text;
  return part;
}

function createSegmentSpan(name: string, segmentPath: string): HTMLSpanElement {
  const segment = document.createElement("span");
  segment.className = "tree-segment";
  segment.dataset["segmentPath"] = segmentPath;
  segment.textContent = name;
  return segment;
}

function populateExpandedJoinedLabel(label: HTMLSpanElement, row: EntryRow): void {
  const joinedPath = row.names.join(PATH_SEPARATOR);
  if (RIGHT_TO_LEFT_TEXT.test(joinedPath)) {
    const startPart = createPart("tree-label-start", joinedPath);
    startPart.dir = "auto";
    label.append(startPart);
    return;
  }

  const startPart = createPart("tree-label-start", "");
  startPart.dir = "auto";
  const lastIndex = row.names.length - 1;
  for (let index = 0; index < lastIndex; index++) {
    startPart.append(
      createSegmentSpan(row.names[index]!, row.segmentPaths[index]!),
      document.createTextNode(PATH_SEPARATOR),
    );
  }

  const endPart = createPart("tree-label-end", "");
  const endText = createPart("tree-label-end-text", "");
  endText.append(createSegmentSpan(row.names[lastIndex]!, row.segmentPaths[lastIndex]!));
  endPart.append(endText);
  label.append(startPart, endPart);
}

export function createRowLabel(row: EntryRow): HTMLSpanElement {
  const label = document.createElement("span");
  label.className = row.names.length > 1 ? "tree-label tree-label-joined" : "tree-label";
  label.title = row.path;

  if (row.entry.kind === "directory" && row.names.length > 1 && row.expanded) {
    populateExpandedJoinedLabel(label, row);
    return label;
  }

  const { start, end } =
    row.entry.kind === "directory"
      ? splitJoinedDirectories(row.names)
      : splitFileName(row.entry.name);
  const startPart = createPart("tree-label-start", start);
  startPart.dir = "auto";
  label.append(startPart);
  if (end.length > 0) {
    const endPart = createPart("tree-label-end", "");
    endPart.append(createPart("tree-label-end-text", end));
    label.append(endPart);
  }
  return label;
}
