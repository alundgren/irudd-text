import "../theme/reading-font.css";
import { languageForName } from "@irudd-text/editor-view";
import { memo, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { InlineContent, type PageLinks } from "./InlineContent.tsx";
import { parseMarkdown, type Block, type ListItem } from "./markdown/blocks.ts";
import { plainTextOf } from "./markdown/inline.ts";
import { keyBlocks, type KeyedBlock } from "./markdown/keyed-blocks.ts";

const NAMES_OF_LANGUAGES: Readonly<Record<string, string>> = {
  javascript: "js",
  typescript: "ts",
  markdown: "md",
  python: "py",
  bash: "sh",
  shell: "sh",
  powershell: "ps1",
};

export function headingId(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

const ColouredCode = memo(function ColouredCode({
  text,
  language,
}: {
  readonly text: string;
  readonly language: string;
}): ReactNode {
  const { tokenizeLine } = languageForName(
    `code.${NAMES_OF_LANGUAGES[language.toLowerCase()] ?? language}`,
  );
  let state = "";
  return text.split("\n").map((line, number) => {
    const { tokens, stateAfter } = tokenizeLine(line, state);
    state = stateAfter;
    const parts: ReactNode[] = [];
    let at = 0;
    for (const token of tokens) {
      parts.push(line.slice(at, token.from));
      parts.push(
        <span key={token.from} data-token={token.kind}>
          {line.slice(token.from, token.to)}
        </span>,
      );
      at = token.to;
    }
    return (
      <span key={number} className="code-line">
        {parts}
        {line.slice(at)}
        {"\n"}
      </span>
    );
  });
});

const Item = memo(function Item({
  item,
  isTight,
  links,
}: {
  readonly item: ListItem;
  readonly isTight: boolean;
  readonly links: PageLinks;
}): ReactNode {
  return (
    <li data-line={item.line} data-end-line={item.endLine} data-task={item.isDone !== undefined}>
      {item.isDone !== undefined && (
        <input type="checkbox" checked={item.isDone} readOnly tabIndex={-1} aria-label="Done" />
      )}
      {item.blocks.map((block, index) =>
        isTight && block.kind === "paragraph" ? (
          <span key={index}>
            <InlineContent content={block.content} links={links} />
          </span>
        ) : (
          <PageBlock key={index} block={block} links={links} />
        ),
      )}
    </li>
  );
});

const PageBlock = memo(function PageBlock({
  block,
  links,
}: {
  readonly block: Block;
  readonly links: PageLinks;
}): ReactNode {
  const place = { "data-line": block.line, "data-end-line": block.endLine };
  switch (block.kind) {
    case "heading": {
      const Heading = `h${block.level as 1 | 2 | 3 | 4 | 5 | 6}` as const;
      return (
        <Heading {...place} data-heading={headingId(plainTextOf(block.content))}>
          <InlineContent content={block.content} links={links} />
        </Heading>
      );
    }
    case "paragraph":
      return (
        <p {...place}>
          <InlineContent content={block.content} links={links} />
        </p>
      );
    case "code":
      return (
        <pre {...place} data-scrolls>
          <code>
            <ColouredCode text={block.text} language={block.language} />
          </code>
        </pre>
      );
    case "rule":
      return <hr {...place} />;
    case "quote":
      return (
        <blockquote {...place}>
          {block.blocks.map((inside, index) => (
            <PageBlock key={index} block={inside} links={links} />
          ))}
        </blockquote>
      );
    case "list": {
      const items = block.items.map((item, index) => (
        <Item key={index} item={item} isTight={block.isTight} links={links} />
      ));
      return block.start === undefined ? (
        <ul {...place}>{items}</ul>
      ) : (
        <ol {...place} start={block.start}>
          {items}
        </ol>
      );
    }
    case "table":
      return (
        <div className="table-frame" data-scrolls {...place}>
          <table>
            <thead>
              <tr>
                {block.header.cells.map((cell, column) => (
                  <th key={column} align={block.alignments[column]}>
                    <InlineContent content={cell} links={links} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, index) => (
                <tr key={index} data-line={row.line} data-end-line={row.endLine}>
                  {row.cells.map((cell, column) => (
                    <td key={column} align={block.alignments[column]}>
                      <InlineContent content={cell} links={links} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
});

export const MarkdownPage = memo(function MarkdownPage({
  markdown,
  links,
}: {
  readonly markdown: string;
  readonly links: PageLinks;
}): ReactNode {
  const shown = useRef<readonly KeyedBlock[]>([]);
  const blocks = useMemo(() => keyBlocks(shown.current, parseMarkdown(markdown)), [markdown]);
  useLayoutEffect(() => {
    shown.current = blocks;
  }, [blocks]);
  return (
    <article className="page-text">
      {blocks.map(({ key, block }) => (
        <PageBlock key={key} block={block} links={links} />
      ))}
    </article>
  );
});
