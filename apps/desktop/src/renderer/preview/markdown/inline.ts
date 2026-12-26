export type Inline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "break" }
  | { readonly kind: "strong" | "emphasis" | "struck"; readonly children: readonly Inline[] }
  | { readonly kind: "link"; readonly href: string; readonly children: readonly Inline[] }
  | { readonly kind: "image"; readonly source: string; readonly description: string };

export type LinkTargets = ReadonlyMap<string, string>;

interface Found {
  readonly inline: Inline;
  readonly end: number;
}

type Reader = (text: string, at: number, links: LinkTargets) => Found | undefined;

const ESCAPABLE = /[!-/:-@[-`{-~]/;
const BACKTICKS = /`+/y;
const PADDED_CODE = /^ .*[^ ].* $|^ [^ ] $/;
const ANGLE_ADDRESS = /<((?:https?:\/\/|mailto:)[^\s<>]+|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/y;
const ANGLE_SCHEME = /^(?:https?|mailto):/;
const ANGLE_BR = /<br\s*\/?>/iy;
const ANGLE_TAG = /<!--[\s\S]*?-->|<\/?[a-z][^<>]*>/iy;
const BARE_ADDRESS = /https?:\/\/[^\s<>]*[^\s<>.,:;!?'")\]*_~]/y;
const NAMED_CHARACTER = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/iy;
const WHITESPACE = /\s/;
const EMPTY_LINKS: LinkTargets = new Map();
const EMPHASIS_RUNS: Readonly<Record<string, RegExp>> = {
  "*": /\*+/y,
  _: /_+/y,
  "~": /~+/y,
};
const NAMED_CHARACTERS: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  copy: "\u00a9",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  larr: "\u2190",
  rarr: "\u2192",
  times: "\u00d7",
};
const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const MAX_DEPTH = 20;

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

function findClosingBracket(text: string, at: number): number {
  let depth = 0;
  for (let index = at; index < text.length; index++) {
    const character = text[index];
    if (character === "\\") {
      index++;
    } else if (character === "[") {
      depth++;
    } else if (character === "]" && --depth === 0) {
      return index;
    }
  }
  return -1;
}

const LINK_TARGET =
  /\(\s*(?:<([^>\n]*)>|((?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/y;
const LINK_LABEL = /\[([^\]]*)\]/y;

export function linkLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function readTarget(
  text: string,
  closing: number,
  label: string,
  links: LinkTargets,
): { readonly href: string; readonly end: number } | undefined {
  const direct = matchAt(LINK_TARGET, text, closing + 1);
  if (direct) {
    const href = (direct[1] ?? direct[2] ?? "").replace(/\\([!-/:-@[-`{-~])/g, "$1");
    return { href, end: closing + 1 + direct[0].length };
  }
  const reference = matchAt(LINK_LABEL, text, closing + 1);
  const href = links.get(linkLabel(reference?.[1] || label));
  return href === undefined ? undefined : { href, end: closing + 1 + (reference?.[0].length ?? 0) };
}

const readEscape: Reader = (text, at) => {
  const next = text[at + 1];
  if (next === "\n") {
    return { inline: { kind: "break" }, end: at + 2 };
  }
  return next !== undefined && ESCAPABLE.test(next)
    ? { inline: { kind: "text", text: next }, end: at + 2 }
    : undefined;
};

const readCode: Reader = (text, at) => {
  const fence = matchAt(BACKTICKS, text, at)![0];
  let search = at + fence.length;
  while (search < text.length) {
    const closing = text.indexOf(fence, search);
    if (closing === -1) {
      break;
    }
    const isExact = text[closing + fence.length] !== "`" && text[closing - 1] !== "`";
    if (isExact) {
      const inside = text.slice(at + fence.length, closing).replace(/\n/g, " ");
      const isPadded = PADDED_CODE.test(inside);
      return {
        inline: { kind: "code", text: isPadded ? inside.slice(1, -1) : inside },
        end: closing + fence.length,
      };
    }
    search = closing + 1;
  }
  return { inline: { kind: "text", text: fence }, end: at + fence.length };
};

const readImage: Reader = (text, at, links) => {
  if (text[at + 1] !== "[") {
    return undefined;
  }
  const closing = findClosingBracket(text, at + 1);
  const description = text.slice(at + 2, closing);
  const target = closing === -1 ? undefined : readTarget(text, closing, description, links);
  return target && { inline: { kind: "image", source: target.href, description }, end: target.end };
};

const readLink: Reader = (text, at, links) => {
  const closing = findClosingBracket(text, at);
  const label = text.slice(at + 1, closing);
  const target = closing === -1 ? undefined : readTarget(text, closing, label, links);
  return (
    target && {
      inline: { kind: "link", href: target.href, children: parseInline(label, links) },
      end: target.end,
    }
  );
};

const readAngle: Reader = (text, at) => {
  const address = matchAt(ANGLE_ADDRESS, text, at);
  if (address) {
    const shown = address[1]!;
    const href = ANGLE_SCHEME.test(shown) ? shown : `mailto:${shown}`;
    return {
      inline: { kind: "link", href, children: [{ kind: "text", text: shown }] },
      end: at + address[0].length,
    };
  }
  const lineBreak = matchAt(ANGLE_BR, text, at);
  if (lineBreak) {
    return { inline: { kind: "break" }, end: at + lineBreak[0].length };
  }
  const tag = matchAt(ANGLE_TAG, text, at);
  return tag ? { inline: { kind: "text", text: "" }, end: at + tag[0].length } : undefined;
};

const readBareAddress: Reader = (text, at) => {
  const before = text[at - 1];
  const address = matchAt(BARE_ADDRESS, text, at)?.[0];
  if (!address || (before !== undefined && WORD_CHARACTER.test(before))) {
    return undefined;
  }
  return {
    inline: { kind: "link", href: address, children: [{ kind: "text", text: address }] },
    end: at + address.length,
  };
};

const readNamedCharacter: Reader = (text, at) => {
  const match = matchAt(NAMED_CHARACTER, text, at);
  if (!match) {
    return undefined;
  }
  const code = match[1] ? Number(match[1]) : Number.parseInt(match[2] ?? "", 16);
  const named = match[3] === undefined ? undefined : NAMED_CHARACTERS[match[3]];
  const isValidCode = code > 0 && code <= 0x10ffff;
  const character = named ?? (isValidCode ? String.fromCodePoint(code) : undefined);
  return character === undefined
    ? undefined
    : { inline: { kind: "text", text: character }, end: at + match[0].length };
};

function canOpen(text: string, at: number, marker: string): boolean {
  const before = text[at - 1] ?? " ";
  const after = text[at + marker.length] ?? " ";
  return !WHITESPACE.test(after) && !(marker.startsWith("_") && WORD_CHARACTER.test(before));
}

function findClosingMarker(text: string, from: number, marker: string): number {
  const character = marker[0]!;
  const runPattern = EMPHASIS_RUNS[character]!;
  for (let index = from; index < text.length; index++) {
    if (text[index] === "\\") {
      index++;
    } else if (text[index] === "`") {
      const code = readCode(text, index, EMPTY_LINKS);
      index = code ? code.end - 1 : index;
    } else if (text[index] === character) {
      const run = matchAt(runPattern, text, index)![0].length;
      const after = text[index + run] ?? " ";
      const isWordEnd = !WHITESPACE.test(text[index - 1] ?? " ");
      const isSplitWord = character === "_" && WORD_CHARACTER.test(after);
      if (run >= marker.length && run !== 3 - marker.length && isWordEnd && !isSplitWord) {
        return index + (run > marker.length ? run - marker.length : 0);
      }
      index += run - 1;
    }
  }
  return -1;
}

const readEmphasis: Reader = (text, at, links) => {
  const character = text[at]!;
  const run = matchAt(EMPHASIS_RUNS[character]!, text, at)![0];
  const wanted = character === "~" ? 2 : Math.min(2, run.length);
  for (const length of wanted === 2 && character !== "~" ? [2, 1] : [wanted]) {
    const marker = character.repeat(length);
    const from = at + length;
    const closing =
      run.length >= length && canOpen(text, at, marker)
        ? findClosingMarker(text, from, marker)
        : -1;
    if (closing > from) {
      const children = parseInline(text.slice(from, closing), links);
      const kind = character === "~" ? "struck" : length === 2 ? "strong" : "emphasis";
      return { inline: { kind, children }, end: closing + length };
    }
  }
  return { inline: { kind: "text", text: run }, end: at + run.length };
};

const readLineEnd: Reader = (text, at) => ({
  inline: text.slice(at - 2, at) === "  " ? { kind: "break" } : { kind: "text", text: " " },
  end: at + 1,
});

const READERS: Readonly<Record<string, Reader>> = {
  "\\": readEscape,
  "`": readCode,
  "!": readImage,
  "[": readLink,
  "<": readAngle,
  "&": readNamedCharacter,
  "*": readEmphasis,
  _: readEmphasis,
  "~": readEmphasis,
  "\n": readLineEnd,
  h: readBareAddress,
};

let depth = 0;

export function parseInline(text: string, links: LinkTargets = new Map()): readonly Inline[] {
  if (depth >= MAX_DEPTH) {
    return [{ kind: "text", text }];
  }
  depth++;
  try {
    return readAll(text, links);
  } finally {
    depth--;
  }
}

function readAll(text: string, links: LinkTargets): readonly Inline[] {
  const inlines: Inline[] = [];
  let plain = "";
  const add = (inline: Inline): void => {
    if (inline.kind === "text") {
      plain += inline.text;
      return;
    }
    if (plain.length > 0) {
      inlines.push({ kind: "text", text: inline.kind === "break" ? plain.trimEnd() : plain });
      plain = "";
    }
    inlines.push(inline);
  };
  let at = 0;
  while (at < text.length) {
    const found = READERS[text[at]!]?.(text, at, links);
    if (found) {
      add(found.inline);
      at = found.end;
    } else {
      plain += text[at]!;
      at++;
    }
  }
  if (plain.length > 0) {
    inlines.push({ kind: "text", text: plain });
  }
  return inlines;
}

export function plainTextOf(inlines: readonly Inline[]): string {
  return inlines
    .map((inline) => {
      switch (inline.kind) {
        case "text":
        case "code":
          return inline.text;
        case "break":
          return " ";
        case "image":
          return inline.description;
        default:
          return plainTextOf(inline.children);
      }
    })
    .join("");
}
