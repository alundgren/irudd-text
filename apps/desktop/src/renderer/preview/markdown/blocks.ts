import { linkLabel, parseInline, type Inline, type LinkTargets } from "./inline.ts";

interface Placed {
  readonly line: number;
  readonly endLine: number;
}

export interface ListItem extends Placed {
  readonly isDone: boolean | undefined;
  readonly blocks: readonly Block[];
}

export type Alignment = "left" | "center" | "right" | undefined;

export interface TableRow extends Placed {
  readonly cells: readonly (readonly Inline[])[];
}

export type Block = Placed &
  (
    | { readonly kind: "heading"; readonly level: number; readonly content: readonly Inline[] }
    | { readonly kind: "paragraph"; readonly content: readonly Inline[] }
    | { readonly kind: "code"; readonly language: string; readonly text: string }
    | { readonly kind: "quote"; readonly blocks: readonly Block[] }
    | {
        readonly kind: "list";
        readonly start: number | undefined;
        readonly isTight: boolean;
        readonly items: readonly ListItem[];
      }
    | {
        readonly kind: "table";
        readonly alignments: readonly Alignment[];
        readonly header: TableRow;
        readonly rows: readonly TableRow[];
      }
    | { readonly kind: "rule" }
  );

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const INDENTED_CODE = /^(?: {4}|\t)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+|$)(.*)$/;
const PARAGRAPH_LIST_START = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\S/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const TABLE_DIVIDER = /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const LINK_DEFINITION = /^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+["'(].*["')])?\s*$/;
const UNDERLINE = /^ {0,3}(=+|-+)\s*$/;
const HTML_START = /^ {0,3}<(?:!--|\/?[a-z][\w-]*(?:\s|>|\/>|$))/i;
const TASK = /^\[([ xX])\]\s+/;
const NON_WHITESPACE = /\S/;
const DIGIT = /\d/;
const MAX_NESTING = 12;

interface Source {
  readonly lines: readonly string[];
  readonly firstLine: number;
  readonly links: LinkTargets;
  readonly nesting: number;
}

interface ReadBlock {
  readonly block: Block | undefined;
  readonly next: number;
}

function findLine(
  lines: readonly string[],
  from: number,
  isWanted: (line: string) => boolean,
): number {
  let at = from;
  while (at < lines.length && !isWanted(lines[at]!)) {
    at++;
  }
  return at;
}

type ReadAt = (source: Source, at: number) => ReadBlock | undefined;

function isBlank(line: string | undefined): boolean {
  return line === undefined || line.trim().length === 0;
}

function placedAt(source: Source, at: number, next: number): Placed {
  return { line: source.firstLine + at, endLine: source.firstLine + next - 1 };
}

function parseInside(source: Source, lines: readonly string[], at: number): readonly Block[] {
  if (source.nesting >= MAX_NESTING) {
    return [];
  }
  return parseLines({
    lines,
    firstLine: source.firstLine + at,
    links: source.links,
    nesting: source.nesting + 1,
  });
}

function isClosingFence(line: string, markerChar: string, minCount: number): boolean {
  let index = 0;
  while (index < 3 && index < line.length && line[index] === " ") {
    index++;
  }
  let count = 0;
  while (index < line.length && line[index] === markerChar) {
    count++;
    index++;
  }
  if (count < minCount) {
    return false;
  }
  while (index < line.length) {
    const code = line.charCodeAt(index);
    if (code !== 32 && code !== 9 && code !== 13) {
      return false;
    }
    index++;
  }
  return true;
}

function stripUpToSpaces(line: string, maxSpaces: number): string {
  if (maxSpaces === 0) {
    return line;
  }
  let removed = 0;
  while (removed < maxSpaces && removed < line.length && line[removed] === " ") {
    removed++;
  }
  return removed === 0 ? line : line.slice(removed);
}

const readFence: ReadAt = (source, at) => {
  const fence = FENCE.exec(source.lines[at]!);
  if (!fence) {
    return undefined;
  }
  const indent = fence[1]!.length;
  const markerChar = fence[2]![0]!;
  const markerLen = fence[2]!.length;
  const end = findLine(source.lines, at + 1, (line) => isClosingFence(line, markerChar, markerLen));
  const next = Math.min(source.lines.length, end + 1);
  const text = source.lines
    .slice(at + 1, end)
    .map((line) => stripUpToSpaces(line, indent))
    .join("\n");
  return {
    block: { ...placedAt(source, at, next), kind: "code", language: fence[3]!, text },
    next,
  };
};

const readIndentedCode: ReadAt = (source, at) => {
  if (!INDENTED_CODE.test(source.lines[at]!)) {
    return undefined;
  }
  let next = at;
  while (
    next < source.lines.length &&
    (isBlank(source.lines[next]) || INDENTED_CODE.test(source.lines[next]!))
  ) {
    next++;
  }
  while (isBlank(source.lines[next - 1])) {
    next--;
  }
  const text = source.lines
    .slice(at, next)
    .map((line) => line.replace(INDENTED_CODE, ""))
    .join("\n");
  return { block: { ...placedAt(source, at, next), kind: "code", language: "", text }, next };
};

const readHeading: ReadAt = (source, at) => {
  const heading = HEADING.exec(source.lines[at]!);
  return (
    (heading && {
      block: {
        ...placedAt(source, at, at + 1),
        kind: "heading" as const,
        level: heading[1]!.length,
        content: parseInline(heading[2] ?? "", source.links),
      },
      next: at + 1,
    }) ??
    undefined
  );
};

const readRule: ReadAt = (source, at) =>
  RULE.test(source.lines[at]!)
    ? { block: { ...placedAt(source, at, at + 1), kind: "rule" }, next: at + 1 }
    : undefined;

const readQuote: ReadAt = (source, at) => {
  const inside: string[] = [];
  let next = at;
  while (next < source.lines.length) {
    const quoted = QUOTE.exec(source.lines[next]!);
    const continues = next > at && !isBlank(source.lines[next]) && !startsBlock(source, next);
    if (!quoted && !continues) {
      break;
    }
    inside.push(quoted ? quoted[1]! : source.lines[next]!);
    next++;
  }
  return next === at
    ? undefined
    : {
        block: {
          ...placedAt(source, at, next),
          kind: "quote",
          blocks: parseInside(source, inside, at),
        },
        next,
      };
};

function listKind(marker: string): string {
  return DIGIT.test(marker) ? marker.at(-1)! : marker;
}

function endOfItem(source: Source, at: number, indent: number): number {
  let next = at + 1;
  while (next < source.lines.length) {
    const line = source.lines[next]!;
    if (isBlank(line)) {
      const following = findLine(source.lines, next + 1, (later) => !isBlank(later));
      if ((source.lines[following]?.search(NON_WHITESPACE) ?? -1) < indent) {
        break;
      }
      next = following;
    } else if (
      line.search(NON_WHITESPACE) < indent &&
      (isBlank(source.lines[next - 1]) || startsBlock(source, next))
    ) {
      break;
    }
    next++;
  }
  return next;
}

function readItem(source: Source, at: number, found: RegExpExecArray): ListItem & { next: number } {
  const [, lead, marker, space, rest] = found as unknown as [
    string,
    string,
    string,
    string,
    string,
  ];
  const padding = space.length === 0 || space.length > 4 ? 1 : space.length;
  const indent = lead.length + marker.length + padding;
  const next = endOfItem(source, at, indent);
  const task = TASK.exec(rest);
  const inside = [
    (space.length > 4 ? space.slice(1) : "") + (task ? rest.slice(task[0].length) : rest),
    ...source.lines
      .slice(at + 1, next)
      .map((line) => line.slice(Math.min(indent, Math.max(0, line.search(/\S/))))),
  ];
  return {
    ...placedAt(source, at, next),
    isDone: task ? task[1] !== " " : undefined,
    blocks: parseInside(source, inside, at),
    next,
  };
}

const readList: ReadAt = (source, at) => {
  const first = LIST_ITEM.exec(source.lines[at]!);
  if (!first) {
    return undefined;
  }
  const kind = listKind(first[2]!);
  const items: ListItem[] = [];
  let next = at;
  let end = at;
  let isTight = true;
  while (next < source.lines.length) {
    const found = LIST_ITEM.exec(source.lines[next]!);
    if (!found || listKind(found[2]!) !== kind || RULE.test(source.lines[next]!)) {
      break;
    }
    const { next: afterItem, ...item } = readItem(source, next, found);
    items.push(item);
    end = afterItem;
    next = afterItem;
    while (next < source.lines.length && isBlank(source.lines[next])) {
      next++;
    }
    const isFollowed = LIST_ITEM.test(source.lines[next] ?? "");
    const paragraphs = item.blocks.filter((block) => block.kind === "paragraph").length;
    isTight &&= !(next > afterItem && isFollowed) && paragraphs < 2;
  }
  const start = /\d/.test(first[2]!) ? Number.parseInt(first[2]!, 10) : undefined;
  return {
    block: { ...placedAt(source, at, end), kind: "list", start, isTight, items },
    next: end,
  };
};

function splitCells(line: string): readonly string[] {
  const inner = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  const cells: string[] = [];
  let cell = "";
  let isInCode = false;
  for (let index = 0; index < inner.length; index++) {
    const character = inner[index]!;
    if (character === "\\" && inner[index + 1] === "|") {
      cell += "|";
      index++;
    } else if (character === "|" && !isInCode) {
      cells.push(cell.trim());
      cell = "";
    } else {
      isInCode = character === "`" ? !isInCode : isInCode;
      cell += character;
    }
  }
  return [...cells, cell.trim()];
}

const readTable: ReadAt = (source, at) => {
  const headerLine = source.lines[at]!;
  const dividerLine = source.lines[at + 1];
  if (!headerLine.includes("|") || !dividerLine || !TABLE_DIVIDER.test(dividerLine)) {
    return undefined;
  }
  const headerCells = splitCells(headerLine);
  const dividers = splitCells(dividerLine);
  if (headerCells.length !== dividers.length) {
    return undefined;
  }
  const toRow = (index: number): TableRow => ({
    ...placedAt(source, index, index + 1),
    cells: splitCells(source.lines[index]!)
      .slice(0, headerCells.length)
      .map((cell) => parseInline(cell, source.links)),
  });
  let next = at + 2;
  while (!isBlank(source.lines[next]) && source.lines[next]!.includes("|")) {
    next++;
  }
  return {
    block: {
      ...placedAt(source, at, next),
      kind: "table",
      alignments: dividers.map((divider) => {
        const isCentred = divider.startsWith(":") && divider.endsWith(":");
        return isCentred ? "center" : divider.endsWith(":") ? "right" : undefined;
      }),
      header: toRow(at),
      rows: Array.from({ length: next - at - 2 }, (_, index) => toRow(at + 2 + index)),
    },
    next,
  };
};

const readHtml: ReadAt = (source, at) => {
  if (!HTML_START.test(source.lines[at]!)) {
    return undefined;
  }
  const isComment = source.lines[at]!.trimStart().startsWith("<!--");
  const isLast = (line: string): boolean => (isComment ? line.includes("-->") : isBlank(line));
  const end = findLine(source.lines, at, isLast);
  const next = isComment ? Math.min(source.lines.length, end + 1) : end;
  const text = isComment ? "" : source.lines.slice(at, next).join("\n");
  const content = parseInline(text, source.links).filter(
    (inline) => inline.kind !== "text" || inline.text.trim().length > 0,
  );
  return {
    block:
      content.length === 0
        ? undefined
        : { ...placedAt(source, at, next), kind: "paragraph", content },
    next,
  };
};

const readDefinition: ReadAt = (source, at) =>
  LINK_DEFINITION.test(source.lines[at]!) ? { block: undefined, next: at + 1 } : undefined;

function startsBlock(source: Source, at: number): boolean {
  const line = source.lines[at]!;
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    HTML_START.test(line) ||
    PARAGRAPH_LIST_START.test(line)
  );
}

const readParagraph: ReadAt = (source, at) => {
  let next = at + 1;
  let level: number | undefined;
  while (next < source.lines.length && !isBlank(source.lines[next])) {
    const underline = UNDERLINE.exec(source.lines[next]!);
    if (underline) {
      level = underline[1]!.startsWith("=") ? 1 : 2;
      next++;
      break;
    }
    if (startsBlock(source, next)) {
      break;
    }
    next++;
  }
  const lines = source.lines.slice(at, level === undefined ? next : next - 1);
  const content = parseInline(
    lines
      .map((line) => line.trimStart())
      .join("\n")
      .trimEnd(),
    source.links,
  );
  const placed = placedAt(source, at, next);
  return {
    block:
      level === undefined
        ? { ...placed, kind: "paragraph", content }
        : { ...placed, kind: "heading", level, content },
    next,
  };
};

const READERS: readonly ReadAt[] = [
  readIndentedCode,
  readFence,
  readHeading,
  readRule,
  readQuote,
  readList,
  readTable,
  readDefinition,
  readHtml,
  readParagraph,
];

function parseLines(source: Source): readonly Block[] {
  const blocks: Block[] = [];
  let at = 0;
  while (at < source.lines.length) {
    if (isBlank(source.lines[at])) {
      at++;
      continue;
    }
    for (const read of READERS) {
      const found = read(source, at);
      if (found) {
        if (found.block) {
          blocks.push(found.block);
        }
        at = found.next;
        break;
      }
    }
  }
  return blocks;
}

export function parseMarkdown(markdown: string): readonly Block[] {
  const lines = markdown.replace(/\t/g, "    ").split("\n");
  const hasFrontMatter = lines[0] === "---";
  const frontMatterEnd = hasFrontMatter ? lines.indexOf("---", 1) : -1;
  const body = frontMatterEnd === -1 ? lines : lines.with(0, "").fill("", 0, frontMatterEnd + 1);
  const links = new Map<string, string>();
  for (const line of body) {
    if (!line.includes("]:")) {
      continue;
    }
    const definition = LINK_DEFINITION.exec(line);
    if (definition && !links.has(linkLabel(definition[1]!))) {
      links.set(linkLabel(definition[1]!), definition[2]!);
    }
  }
  return parseLines({ lines: body, firstLine: 1, links, nesting: 0 });
}
