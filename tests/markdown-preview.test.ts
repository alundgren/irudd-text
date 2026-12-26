import fs from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parseMarkdown, type Block } from "../apps/desktop/src/renderer/preview/markdown/blocks.ts";
import {
  parseInline,
  plainTextOf,
  type Inline,
} from "../apps/desktop/src/renderer/preview/markdown/inline.ts";
import { keyBlocks } from "../apps/desktop/src/renderer/preview/markdown/keyed-blocks.ts";

function sketchInline(inlines: readonly Inline[]): string {
  return inlines
    .map((inline) => {
      switch (inline.kind) {
        case "text":
          return inline.text;
        case "code":
          return `<code ${inline.text}>`;
        case "break":
          return "<br>";
        case "image":
          return `<img ${inline.source} ${inline.description}>`;
        case "link":
          return `<a ${inline.href}>${sketchInline(inline.children)}</a>`;
        default:
          return `<${inline.kind}>${sketchInline(inline.children)}</${inline.kind}>`;
      }
    })
    .join("");
}

function sketch(blocks: readonly Block[]): unknown[] {
  return blocks.map((block) => {
    switch (block.kind) {
      case "heading":
        return `h${block.level} ${sketchInline(block.content)}`;
      case "paragraph":
        return sketchInline(block.content);
      case "code":
        return `code(${block.language}) ${block.text}`;
      case "rule":
        return "rule";
      case "quote":
        return { quote: sketch(block.blocks) };
      case "list":
        return {
          [block.start === undefined ? "bullets" : `from ${block.start}`]: block.items.map((item) =>
            item.isDone === undefined ? sketch(item.blocks) : [item.isDone, ...sketch(item.blocks)],
          ),
        };
      case "table":
        return {
          table: [block.header, ...block.rows].map((row) => row.cells.map(sketchInline).join("|")),
        };
    }
  });
}

describe("words inside a Markdown line", () => {
  it.each([
    [
      "**bold** and *lean* and _also_",
      "<strong>bold</strong> and <emphasis>lean</emphasis> and <emphasis>also</emphasis>",
    ],
    ["***both***", "<strong><emphasis>both</emphasis></strong>"],
    ["**a *b* c**", "<strong>a <emphasis>b</emphasis> c</strong>"],
    ["~~gone~~", "<struck>gone</struck>"],
    ["snake_case_name and 2 * 3 * 4", "snake_case_name and 2 * 3 * 4"],
    ["`a * b` and ``x ` y``", "<code a * b> and <code x ` y>"],
    ['[name](./a%20b.md "title")', "<a ./a%20b.md>name</a>"],
    ["[a `]` b](c)", "[a <code ]> b](c)"],
    ["![alt text](pic.png)", "<img pic.png alt text>"],
    [
      "see https://example.com/a_b_c.",
      "see <a https://example.com/a_b_c>https://example.com/a_b_c</a>.",
    ],
    ["<https://example.com>", "<a https://example.com>https://example.com</a>"],
    ["\\*plain\\* &amp; &#65; &unknown;", "*plain* & A &unknown;"],
    ["one  \ntwo\nthree", "one<br>two three"],
    ["**never closed", "**never closed"],
  ])("reads %s", (markdown, expected) => {
    expect(sketchInline(parseInline(markdown))).toBe(expected);
  });

  it("survives thousands of unclosed markers", () => {
    const startedAt = performance.now();

    parseInline("*a **b _c [d ".repeat(400));

    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });
});

describe("blocks of a Markdown file", () => {
  it("reads headings, paragraphs, rules and code", () => {
    const blocks = parseMarkdown(
      "# One #\n\nTwo\nlines\n\nThree\n---\n\n---\n\n```ts\nconst a = 1;\n\n# not a heading\n```\n\n    indented",
    );

    expect(sketch(blocks)).toEqual([
      "h1 One",
      "Two lines",
      "h2 Three",
      "rule",
      "code(ts) const a = 1;\n\n# not a heading",
      "code() indented",
    ]);
  });

  it("knows which lines every block came from", () => {
    const blocks = parseMarkdown("# One\n\nTwo\nlines\n\n- a\n- b\n  more\n");

    expect(blocks.map(({ line, endLine }) => [line, endLine])).toEqual([
      [1, 1],
      [3, 4],
      [6, 8],
    ]);
    const list = blocks[2];
    expect(list?.kind === "list" && list.items.map((item) => item.line)).toEqual([6, 7]);
  });

  it("nests lists and keeps numbering and tasks", () => {
    const blocks = parseMarkdown(
      "- a\n  - inner\n    1. deep\n- [x] done\n- [ ] open\n\n3. three\n4. four\n",
    );

    expect(sketch(blocks)).toEqual([
      {
        bullets: [
          ["a", { bullets: [["inner", { "from 1": [["deep"]] }]] }],
          [true, "done"],
          [false, "open"],
        ],
      },
      { "from 3": [["three"], ["four"]] },
    ]);
  });

  it("keeps code and later paragraphs inside their list item", () => {
    const blocks = parseMarkdown(
      "1. first\n\n   more\n\n   ```sh\n   run\n   ```\n2. second\n\nafter",
    );

    expect(sketch(blocks)).toEqual([
      { "from 1": [["first", "more", "code(sh) run"], ["second"]] },
      "after",
    ]);
  });

  it("reads quotes with blocks inside", () => {
    expect(sketch(parseMarkdown("> # Hey\n> you\nthere\n\nout"))).toEqual([
      { quote: ["h1 Hey", "you there"] },
      "out",
    ]);
  });

  it("reads tables with alignment and escaped bars", () => {
    const blocks = parseMarkdown("| a | b |\n| :-: | --: |\n| 1 \\| 2 | `x|y` |\n\nafter");

    expect(sketch(blocks)).toEqual([{ table: ["a|b", "1 | 2|<code x|y>"] }, "after"]);
    expect(blocks[0]?.kind === "table" && blocks[0].alignments).toEqual(["center", "right"]);
  });

  it("follows link definitions and leaves out comments and front matter", () => {
    const blocks = parseMarkdown(
      "---\ntitle: x\n---\n\n<!-- hidden\nstill -->\nSee [the docs][Docs] and [docs].\n\n[docs]: ./docs.md\n",
    );

    expect(sketch(blocks)).toEqual(["See <a ./docs.md>the docs</a> and <a ./docs.md>docs</a>."]);
  });

  it("never treats HTML in a Markdown file as more than its words", () => {
    const blocks = parseMarkdown(
      '<div onclick="x()">\n<b>Hi</b>\n</div>\n\n<script>bad()</script>',
    );

    expect(
      plainTextOf(blocks.flatMap((b) => (b.kind === "paragraph" ? b.content : []))),
    ).not.toMatch(/</);
  });

  it("reads this repository's own documents without losing a line of text", () => {
    for (const file of [
      "README.md",
      "AGENTS.md",
      "docs/architecture.md",
      "docs/design/journeys.md",
    ]) {
      const markdown = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
      const blocks = parseMarkdown(markdown);
      const lastLineOfText = markdown.trimEnd().split("\n").length;

      expect(blocks.at(-1)?.endLine).toBe(lastLineOfText);
    }
  });
});

describe("keeping what is already on the page", () => {
  const written = "# Title\n\nfirst\n\n- one\n- two\n\n```ts\nlet a;\n```\n\nlast";
  const before = keyBlocks([], parseMarkdown(written));

  it("keeps every block but the one that was typed in", () => {
    const after = keyBlocks(before, parseMarkdown(written.replace("first", "first!")));
    expect(after.map(({ key }) => key)).toEqual(before.map(({ key }) => key));
    expect(after.map(({ block }, index) => block === before[index]!.block)).toEqual([
      true,
      false,
      true,
      true,
      true,
    ]);
    expect(after[1]!.block).toEqual(parseMarkdown(written.replace("first", "first!"))[1]);
  });

  it("keeps the other items of a list that was typed in", () => {
    const after = keyBlocks(before, parseMarkdown(written.replace("two", "two!")));
    const itemsOf = (block: Block): readonly unknown[] =>
      block.kind === "list" ? block.items : [];
    expect(itemsOf(after[2]!.block)[0]).toBe(itemsOf(before[2]!.block)[0]);
    expect(itemsOf(after[2]!.block)[1]).not.toBe(itemsOf(before[2]!.block)[1]);
  });

  it("knows the blocks below a new one again, on their new lines", () => {
    const longer = written.replace("first", "first\n\nsecond");
    const after = keyBlocks(before, parseMarkdown(longer));
    const keys = before.map(({ key }) => key);
    expect(after.map(({ block }) => block)).toEqual(parseMarkdown(longer));
    expect(after.map(({ key }) => key)).toEqual([
      ...keys.slice(0, 2),
      expect.any(Number),
      ...keys.slice(2),
    ]);
    expect(new Set(after.map(({ key }) => key)).size).toBe(after.length);
  });

  it("never gives two blocks one key, whatever is cut or added", () => {
    const lines = written.split("\n");
    let shown = before;
    for (let from = 0; from < lines.length; from++) {
      for (const changed of [lines.toSpliced(from, 3), lines.toSpliced(from, 0, "", "# New", "")]) {
        const blocks = parseMarkdown(changed.join("\n"));
        shown = keyBlocks(shown, blocks);
        expect(shown.map(({ block }) => block)).toEqual(blocks);
        expect(new Set(shown.map(({ key }) => key)).size).toBe(blocks.length);
      }
    }
  });

  it("updates nested line numbers when a blank line moves inside a list or quote", () => {
    const looseBefore = "- one\n\n\n- two\n\n- three";
    const looseAfter = "- one\n\n- two\n\n\n- three";
    const keyedBefore = keyBlocks([], parseMarkdown(looseBefore));
    const parsedAfter = parseMarkdown(looseAfter);
    const keyedAfter = keyBlocks(keyedBefore, parsedAfter);
    expect(keyedAfter.map(({ block }) => block)).toEqual(parsedAfter);

    const quoteBefore = "> first\n>\n>\n> second\n>\n> third";
    const quoteAfter = "> first\n>\n> second\n>\n>\n> third";
    const keyedQuoteBefore = keyBlocks([], parseMarkdown(quoteBefore));
    const parsedQuoteAfter = parseMarkdown(quoteAfter);
    const keyedQuoteAfter = keyBlocks(keyedQuoteBefore, parsedQuoteAfter);
    expect(keyedQuoteAfter.map(({ block }) => block)).toEqual(parsedQuoteAfter);
  });
});
