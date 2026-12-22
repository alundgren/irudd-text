import type { Text } from "@irudd-text/core";

const MAX_LINES_READ = 6_000;
const MAX_ENTRIES = 40;

export interface OutlineEntry {
  readonly line: number;
  readonly name: string;
  readonly kind: string;
}

type ReadLine = (line: string) => Omit<OutlineEntry, "line"> | undefined;

function firstMatch(patterns: readonly (readonly [RegExp, string])[]): ReadLine {
  return (line) => {
    for (const [pattern, kind] of patterns) {
      const name = pattern.exec(line)?.[1]?.trim();
      if (name) {
        return { name, kind };
      }
    }
    return undefined;
  };
}

const readScriptLine = firstMatch([
  [/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/, "function"],
  [/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(\w+)/, "class"],
  [/^(?:export\s+)?(?:interface|type|enum)\s+(\w+)/, "type"],
  [/^export\s+const\s+(\w+)/, "constant"],
  [/^const\s+(\w+)\s*=\s*(?:async\s*)?\([^)]*\)\s*(?::[^=]+)?=>/, "function"],
  [/^\s*(?:describe|it|test)\(\s*["'`](.+?)["'`]/, "test"],
]);

const readPythonLine = firstMatch([
  [/^(?:async\s+)?def\s+(\w+)/, "function"],
  [/^class\s+(\w+)/, "class"],
]);

const readMarkupLine = firstMatch([
  [/<h[1-3][^>]*>([^<]+)</i, "heading"],
  [/<title>([^<]+)</i, "title"],
  [/<(?:section|main|header|footer|nav|article)[^>]*\sid="([^"]+)"/i, "part"],
]);

const readStyleLine = firstMatch([[/^([.#@:\w[][^{;]*?)\s*\{/, "rule"]]);

const readConfigLine = firstMatch([
  [/^\[+([^\]]+)\]+/, "part"],
  [/^ {0,2}"([^"]+)"\s*:/, "key"],
  [/^([\w.-]+)\s*:/, "key"],
]);

const READERS: readonly (readonly [RegExp, ReadLine])[] = [
  [/\.(?:[cm]?[jt]sx?)$/i, readScriptLine],
  [/\.py$/i, readPythonLine],
  [/\.(?:html?|xml|svg|vue)$/i, readMarkupLine],
  [/\.(?:css|scss|less)$/i, readStyleLine],
  [/\.(?:json|ya?ml|toml|ini)$/i, readConfigLine],
];

function readHeadings(text: Text, lineCount: number): readonly OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  let isInFence = false;
  for (let line = 1; line <= lineCount; line++) {
    const content = text.line(line).text;
    if (/^\s*(?:```|~~~)/.test(content)) {
      isInFence = !isInFence;
    }
    const heading = isInFence ? null : /^(#{1,6})\s+(.+?)\s*#*$/.exec(content);
    if (heading) {
      entries.push({
        line,
        name: heading[2]!.replace(/[*_`]/g, ""),
        kind: `level-${heading[1]!.length}`,
      });
    }
  }
  return entries;
}

function spreadOver(entries: readonly OutlineEntry[]): readonly OutlineEntry[] {
  if (entries.length <= MAX_ENTRIES) {
    return entries;
  }
  const majorOnly = entries.filter((entry) => /^level-[12]$|^class$/.test(entry.kind));
  return (majorOnly.length > 3 ? majorOnly : entries).slice(0, MAX_ENTRIES);
}

export function outlineOf(fileName: string, text: Text): readonly OutlineEntry[] {
  const lineCount = Math.min(MAX_LINES_READ, text.lines);
  if (/\.(?:md|markdown)$/i.test(fileName)) {
    return spreadOver(readHeadings(text, lineCount));
  }
  const readLine = READERS.find(([pattern]) => pattern.test(fileName))?.[1];
  if (!readLine) {
    return [];
  }
  const entries: OutlineEntry[] = [];
  for (let line = 1; line <= lineCount; line++) {
    const found = readLine(text.line(line).text);
    if (found) {
      entries.push({ ...found, line });
    }
  }
  return spreadOver(entries);
}
