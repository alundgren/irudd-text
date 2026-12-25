import { languageForName } from "@irudd-text/editor-view";
import { useMemo, type ReactNode } from "react";
import { changedLines, type ChangedLine } from "./line-changes.ts";
import type { CodeChange } from "./walk.ts";

type LineOfCode = Pick<ChangedLine, "key" | "text"> & {
  readonly kind: ChangedLine["kind"] | "now";
};

export function CodeLines({
  file,
  lines,
}: {
  readonly file: string;
  readonly lines: readonly LineOfCode[];
}): ReactNode {
  const { tokenizeLine } = languageForName(file.replace(/^.*[\\/]/, ""));
  return (
    <pre data-scrolls>
      {lines.map(({ key, text, kind }) => {
        const parts: ReactNode[] = [];
        let at = 0;
        for (const token of tokenizeLine(text, "").tokens) {
          parts.push(text.slice(at, token.from));
          parts.push(
            <span key={token.from} data-token={token.kind}>
              {text.slice(token.from, token.to)}
            </span>,
          );
          at = token.to;
        }
        return (
          <span key={key} className="walk-line" data-kind={kind}>
            {parts}
            {text.slice(at)}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

export function ChangeView({ change }: { readonly change: CodeChange }): ReactNode {
  const { file, before, after } = change;
  const lines = useMemo(() => changedLines(before, after), [before, after]);
  return (
    <section className="walk-change" aria-label={`Change in ${file}`}>
      <h2>{file}</h2>
      <CodeLines file={file} lines={lines} />
    </section>
  );
}
