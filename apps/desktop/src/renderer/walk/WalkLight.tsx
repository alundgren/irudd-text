import type { DocumentUri, Text } from "@irudd-text/core";
import type { ReactNode } from "react";
import { useArrangement, useDesk, useStage, useText } from "../app/desk-context.ts";
import type { TextGrid } from "../glass/mark-geometry.ts";
import { useStore } from "../shared/store.ts";
import { walkIn } from "./walk-player.ts";
import { valueInLine } from "./value-text.ts";
import type { WalkValues } from "./walk.ts";

const LONGEST_VALUE = 44;
const MOST_VALUES_ON_LINE = 3;

interface ValuesOnLine {
  readonly line: number;
  readonly said: string;
}

function valuesInCode(
  text: Text,
  values: WalkValues,
  first: number,
  last: number,
): readonly ValuesOnLine[] {
  const onLine = new Map<number, string[]>();
  for (const [name, value] of Object.entries(values)) {
    if (!/^[\p{L}_$][\p{L}\p{N}_$.]*$/u.test(name)) {
      continue;
    }
    const word = new RegExp(
      `(?<![\\p{L}\\p{N}_$]|(?<!this)\\.)${name.replaceAll(/[$.]/g, "\\$&")}(?![\\p{L}\\p{N}_$])`,
      "u",
    );
    for (let line = last; line >= first; line--) {
      if (word.test(text.line(line).text)) {
        const said = onLine.get(line) ?? [];
        onLine.set(line, [...said, `${name} = ${valueInLine(value, LONGEST_VALUE)}`]);
        break;
      }
    }
  }
  return [...onLine].map(([line, said]) => ({
    line,
    said: said.slice(0, MOST_VALUES_ON_LINE).join("   "),
  }));
}

export function WalkLight({
  uri,
  grid,
}: {
  readonly uri: DocumentUri;
  readonly grid: () => TextGrid;
}): ReactNode {
  const { walks } = useDesk();
  const walkUri = useArrangement(walkIn);
  useText(uri);
  useText(walkUri ?? uri);
  useStore(walks.played, (played) => played);
  useStage((stage) => stage.isStashOpen);
  const light = walks.lightOn(uri);
  if (!light) {
    return null;
  }
  const { text, lineHeight, columnWidth, textLeft } = grid();
  const { line, endLine, now, values } = light;
  const topOf = (wanted: number): number => (wanted - 1) * lineHeight;
  return (
    <div className="walk-light" aria-hidden="true">
      <div className="walk-light-dim" style={{ top: 0, height: topOf(line) }} />
      <div
        className="walk-light-dim"
        style={{ top: topOf(endLine + 1), height: topOf(text.lines + 1) - topOf(endLine) }}
      />
      {now !== undefined && (
        <div className="walk-light-now" style={{ top: topOf(now), height: lineHeight }} />
      )}
      {valuesInCode(text, values, line, now ?? endLine).map((onLine) => (
        <span
          key={onLine.line}
          style={{
            top: topOf(onLine.line),
            height: lineHeight,
            left: textLeft + (text.line(onLine.line).text.length + 2) * columnWidth,
          }}
        >
          {onLine.said}
        </span>
      ))}
    </div>
  );
}
