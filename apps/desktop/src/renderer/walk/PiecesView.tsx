import type { DocumentUri } from "@irudd-text/core";
import type { ReactNode } from "react";
import { useDesk } from "../app/desk-context.ts";
import { CodeLines } from "./ChangeView.tsx";
import type { Call, CodePiece } from "./walk.ts";

function withoutSharedIndent(code: string): readonly string[] {
  const lines = code.split("\n");
  const indents = lines.filter((line) => line.trim() !== "").map((line) => line.search(/\S/));
  const shared = indents.length === 0 ? 0 : Math.min(...indents);
  return lines.map((line) => line.slice(shared));
}

export function PiecesView({
  uri,
  pieces,
}: {
  readonly uri: DocumentUri;
  readonly pieces: readonly CodePiece[];
}): ReactNode {
  const { walks } = useDesk();
  return pieces.map((piece) => (
    <section key={`${piece.file}:${piece.line}`} className="walk-change walk-piece">
      <button type="button" title="Show it in the file" onClick={() => walks.lookAt(uri, piece)}>
        {piece.file}:{piece.line}
      </button>
      <CodeLines
        file={piece.file}
        lines={withoutSharedIndent(piece.quote).map((text, index) => ({
          key: String(index),
          text,
          kind: piece.line + index === piece.now ? "now" : "same",
        }))}
      />
    </section>
  ));
}

export function CallsView({
  uri,
  calls,
}: {
  readonly uri: DocumentUri;
  readonly calls: readonly Call[];
}): ReactNode {
  const { walks } = useDesk();
  return (
    calls.length > 0 && (
      <section className="walk-calls" aria-label="Who called whom">
        <h2>Who called whom</h2>
        <ol>
          {calls.map(({ name, file, line }) => (
            <li key={`${name} ${file}:${line}`}>
              <button
                type="button"
                title={`${file}:${line}`}
                onClick={() =>
                  walks.lookAt(uri, { file, line, endLine: line, now: line, quote: undefined })
                }
              >
                {name}
              </button>
            </li>
          ))}
        </ol>
      </section>
    )
  );
}
