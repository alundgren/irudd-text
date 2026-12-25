import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const CODE_FILE_LINES = 600;
const LARGE_FILE_LINES = 165_000;
const LARGE_FILE_LINE_LENGTH = 60;
const MARKDOWN_FILE_LINES = 350;
const LONG_LINE_FILE_LINES = 200;
const LONG_LINE_MINIMUM_LENGTH = 400;
const LONG_LINE_LENGTH_STEPS = 7;
const LONG_LINE_STEP_LENGTH = 40;
const TREE_DIRECTORIES = 100;
const FILES_PER_DIRECTORY = 50;
const MARKDOWN_EVERY_NTH_FILE = 5;
const DISTINCT_NEEDLES = 500;
const WORKSPACE_FILES = 20;
const WORDS = [
  "buffer",
  "cursor",
  "window",
  "folder",
  "syntax",
  "render",
  "commit",
  "stream",
  "anchor",
  "layout",
  "signal",
] as const;

export const SEARCH_NEEDLE = "NEEDLE_ALPHA_042";
export const SEARCH_NEEDLE_FILE_COUNT = (TREE_DIRECTORIES * FILES_PER_DIRECTORY) / DISTINCT_NEEDLES;

export interface BenchmarkFixtures {
  readonly rootPath: string;
  readonly codeFilePath: string;
  readonly largeFilePath: string;
  readonly markdownFilePath: string;
  readonly longLineFilePath: string;
  readonly treeRootPath: string;
  readonly workspaceFiles: readonly string[];
  readonly cleanup: () => Promise<void>;
}

function padNumber(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function wordAt(index: number): string {
  return WORDS[index % WORDS.length]!;
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function numberedItems(count: number, createItem: (index: number) => string): string[] {
  return Array.from({ length: count }, (_, index) => createItem(index));
}

function fillToLineCount(
  lineCount: number,
  createBlock: (index: number) => string,
  createSpareLine: (index: number) => string,
): string {
  const lines: string[] = [];
  for (let index = 0; ; index++) {
    const block = createBlock(index).split("\n");
    if (lines.length + block.length > lineCount) {
      break;
    }
    lines.push(...block);
  }
  lines.push(...numberedItems(lineCount - lines.length, createSpareLine));
  return `${lines.join("\n")}\n`;
}

function createCodeBlock(index: number): string {
  const id = padNumber(index, 3);
  const word = wordAt(index);
  const typeName = `${capitalize(word)}${id}`;
  return `/**
 * Keeps ${word} entries in the order they were last used.
 * @template Value what each entry holds
 */
export interface ${typeName}Entry<Value extends object> {
  readonly key: string;
  readonly value: Value;
  readonly tags?: readonly string[];
}

const ${word}Pattern${id} = /^(?<name>[a-z][\\w-]*)(?::(?<line>\\d+))?\\s*$/giu;

export class ${typeName}<Value extends object> {
  readonly #entries = new Map<string, ${typeName}Entry<Value>>();
  static readonly limit = ${(index + 1) * 64};

  // Moves an entry to the end so the oldest one is always first.
  remember(entry: ${typeName}Entry<Value>): void {
    this.#entries.delete(entry.key);
    this.#entries.set(entry.key, entry);
    if (this.#entries.size > ${typeName}.limit) {
      const [oldest] = this.#entries.keys();
      this.#entries.delete(oldest ?? "");
    }
  }

  describe(separator = ", "): string {
    function label(entry: ${typeName}Entry<Value>, position: number): string {
      const suffix = (tags: readonly string[]) => (tags.length > 0 ? \` [\${tags.join("|")}]\` : "");
      return \`\${position + 1}. "\${entry.key}"\${suffix(entry.tags ?? [])}\`;
    }
    return [...this.#entries.values()].map(label).join(separator);
  }
}

export async function load${typeName}(source: string, retries = ${(index % 4) + 1}): Promise<number> {
  let matched = 0;
  for (const line of source.split("\\n")) {
    /* Blank lines and 'quoted' lines are skipped. */
    if (line.trim() === "" || line.startsWith("'")) continue;
    matched += line.match(${word}Pattern${id})?.length ?? 0;
  }
  return matched > 0 || retries === 0 ? matched : load${typeName}(source.trim(), retries - 1);
}
`;
}

function createCodeFile(): string {
  return fillToLineCount(
    CODE_FILE_LINES,
    createCodeBlock,
    (index) => `export const spareLimit${padNumber(index, 3)} = 0x${(index + 16).toString(16)};`,
  );
}

function createLargeFile(): string {
  return numberedItems(LARGE_FILE_LINES, (index) => {
    const words = numberedItems(9, (offset) => wordAt(index + offset * 3)).join(" ");
    return `${padNumber(index, 6)} ${words}`
      .slice(0, LARGE_FILE_LINE_LENGTH)
      .padEnd(LARGE_FILE_LINE_LENGTH, ".")
      .concat("\n");
  }).join("");
}

function createMarkdownBlock(index: number): string {
  const word = wordAt(index);
  const nextWord = wordAt(index + 1);
  return `## Section ${index + 1}: the ${word} and the ${nextWord}

The **${word}** keeps *every* change, and \`${word}.flush()\` writes it out. Read
[the ${nextWord} notes](#section-${index + 1}) before you ~~remove~~ change it.

### Steps

1. Open the ${word}.
2. Check the ${nextWord}:
   - it has a **name**
   - it has a \`size\` above ${index * 10}
3. Close both.

- [x] Read the ${word}
- [ ] Write the ${nextWord}

> The ${word} is slow the first time.
>
> > After that, the ${nextWord} answers from memory.

| Name | Kind | Count |
| :--- | :---: | ---: |
| ${word} | *first* | ${index + 1} |
| ${nextWord} | \`second\` | ${(index + 1) * 12} |

\`\`\`ts
export function count${capitalize(word)}(items: readonly string[]): number {
  return items.filter((item) => item !== "${nextWord}").length;
}
\`\`\`

\`\`\`js
const ${word} = await fetch("https://example.com/${word}");
console.log(\`${word}: \${${word}.status}\`);
\`\`\`

---
`;
}

function createMarkdownFile(): string {
  return fillToLineCount(
    MARKDOWN_FILE_LINES,
    createMarkdownBlock,
    (index) => `- Closing note ${index + 1} about the **${wordAt(index)}**`,
  );
}

function createLongLine(index: number): string {
  const length =
    LONG_LINE_MINIMUM_LENGTH + (index % LONG_LINE_LENGTH_STEPS) * LONG_LINE_STEP_LENGTH;
  let fields = "";
  for (let field = 0; fields.length < length; field++) {
    const word = wordAt(index + field);
    fields += `${word}${field}: { label: "${word} ${index}", size: ${index * field} }, `;
  }
  return `export const row${padNumber(index, 3)} = { ${fields}};`;
}

function treeFileName(directoryIndex: number, fileIndex: number): string {
  const extension =
    fileIndex % MARKDOWN_EVERY_NTH_FILE === MARKDOWN_EVERY_NTH_FILE - 1 ? "md" : "ts";
  const id = `${padNumber(directoryIndex, 3)}-${padNumber(fileIndex, 2)}`;
  return `${wordAt(directoryIndex + fileIndex)}-${id}.${extension}`;
}

function treeFilePath(treeRootPath: string, directoryIndex: number, fileIndex: number): string {
  return path.join(
    treeRootPath,
    `dir-${padNumber(directoryIndex, 3)}`,
    treeFileName(directoryIndex, fileIndex),
  );
}

function createTreeFile(directoryIndex: number, fileIndex: number): string {
  const ordinal = directoryIndex * FILES_PER_DIRECTORY + fileIndex;
  const needle = `NEEDLE_ALPHA_${padNumber(ordinal % DISTINCT_NEEDLES, 3)}`;
  const token = `BENCH_TOKEN_${padNumber(directoryIndex, 3)}_${padNumber(fileIndex, 2)}`;
  const word = wordAt(ordinal);
  if (treeFileName(directoryIndex, fileIndex).endsWith(".md")) {
    return `# Notes on the ${word}

Marker: \`${token}\`

- Search for **${needle}** to find this file.
- It is number ${ordinal} in the workspace.

> The ${wordAt(ordinal + 1)} comes next.
`;
  }
  return `export const token = "${token}";
export const needle = "${needle}";

export interface ${capitalize(word)}Options {
  readonly name: string;
  readonly size?: number;
}

export function create${capitalize(word)}({ name, size = ${ordinal} }: ${capitalize(word)}Options): string {
  return \`\${name}:\${size}:\${token}\`;
}
`;
}

async function writeTree(treeRootPath: string): Promise<void> {
  for (let directoryIndex = 0; directoryIndex < TREE_DIRECTORIES; directoryIndex++) {
    const directoryPath = path.dirname(treeFilePath(treeRootPath, directoryIndex, 0));
    await fs.mkdir(directoryPath, { recursive: true });
    await Promise.all(
      Array.from({ length: FILES_PER_DIRECTORY }, (_, fileIndex) =>
        fs.writeFile(
          treeFilePath(treeRootPath, directoryIndex, fileIndex),
          createTreeFile(directoryIndex, fileIndex),
          "utf8",
        ),
      ),
    );
  }
}

async function writeFixtures(rootPath: string): Promise<Omit<BenchmarkFixtures, "cleanup">> {
  const filesPath = path.join(rootPath, "files");
  const treeRootPath = path.join(rootPath, "workspace");
  const fixtures = {
    rootPath,
    codeFilePath: path.join(filesPath, "code.ts"),
    largeFilePath: path.join(filesPath, "large.txt"),
    markdownFilePath: path.join(filesPath, "guide.md"),
    longLineFilePath: path.join(filesPath, "long-lines.ts"),
    treeRootPath,
    workspaceFiles: numberedItems(WORKSPACE_FILES, (index) =>
      treeFilePath(treeRootPath, index * (TREE_DIRECTORIES / WORKSPACE_FILES), index),
    ),
  };
  await fs.mkdir(filesPath, { recursive: true });
  await Promise.all([
    fs.writeFile(fixtures.codeFilePath, createCodeFile(), "utf8"),
    fs.writeFile(fixtures.largeFilePath, createLargeFile(), "utf8"),
    fs.writeFile(fixtures.markdownFilePath, createMarkdownFile(), "utf8"),
    fs.writeFile(
      fixtures.longLineFilePath,
      `${numberedItems(LONG_LINE_FILE_LINES, createLongLine).join("\n")}\n`,
      "utf8",
    ),
  ]);
  await writeTree(treeRootPath);
  return fixtures;
}

export async function createBenchmarkFixtures(): Promise<BenchmarkFixtures> {
  const temporaryRoot = await fs.realpath(os.tmpdir());
  const rootPath = await fs.mkdtemp(path.join(temporaryRoot, "irudd-bench-files-"));
  const cleanup = () => fs.rm(rootPath, { recursive: true, force: true, maxRetries: 3 });
  try {
    return { ...(await writeFixtures(rootPath)), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
