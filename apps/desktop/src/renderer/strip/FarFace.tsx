import type { Text } from "@irudd-text/core";
import type { DocumentUri } from "@irudd-text/core";
import { useDeferredValue, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useDesk, useGlass, useStage, useText } from "../app/desk-context.ts";
import { fileNameOf } from "../files/file-names.ts";
import { outlineOf } from "../preview/outline.ts";
import { OVERVIEW_LINE_HEIGHT } from "./strip-layout.ts";

const COLUMNS_IN_PICTURE = 110;
const MOST_LINES_IN_PICTURE = 4_000;

function drawLines(canvas: HTMLCanvasElement, text: Text): void {
  const lineCount = Math.min(MOST_LINES_IN_PICTURE, text.lines);
  const pen = canvas.getContext("2d");
  canvas.width = COLUMNS_IN_PICTURE;
  canvas.height = lineCount;
  canvas.style.height = `${lineCount * OVERVIEW_LINE_HEIGHT}px`;
  if (!pen) {
    return;
  }
  const colours = getComputedStyle(canvas);
  const strong = colours.getPropertyValue("--ink");
  const soft = colours.getPropertyValue("--soft");
  for (let number = 1; number <= lineCount; number++) {
    const line = text.line(number).text;
    const words = line.trimStart();
    if (words.length > 0) {
      pen.fillStyle = /^(?:import|\}|\/\/|#\s|--)/.test(words) ? soft : strong;
      pen.globalAlpha = 0.6;
      pen.fillRect(line.length - words.length, number - 1, words.length, 1);
    }
  }
}

function LinePicture({ text }: { readonly text: Text }): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current) {
      drawLines(canvas.current, text);
    }
  }, [text]);
  return <canvas ref={canvas} className="line-picture" aria-hidden="true" />;
}

function describeMarks(count: number): string {
  return count === 1 ? "1 mark" : `${count} marks`;
}

interface FarFaceProps {
  readonly uri: DocumentUri;
  readonly hasLivePage: boolean;
}

export function FarFace(props: FarFaceProps): ReactNode {
  const isFar = useStage((stage) => stage.distance !== "text");
  return isFar ? <SheetFromAfar {...props} /> : null;
}

function SheetFromAfar({ uri, hasLivePage }: FarFaceProps): ReactNode {
  const desk = useDesk();
  const distance = useStage((stage) => stage.distance);
  const scale = useStage((stage) => stage.farScale);
  const text = useDeferredValue(useText(uri));
  const name = fileNameOf(uri);
  const outline = useMemo(() => (text ? outlineOf(name, text) : []), [name, text]);
  const markCount = useGlass(
    (state) =>
      [...state.drafts, ...state.questions.flatMap((question) => question.marks)].filter(
        (mark) => mark.uri === uri,
      ).length,
  );
  const goToLine = (line: number): void => {
    desk.activateSheet(uri);
    desk.stage.showUpClose(uri);
    const start = text?.line(Math.min(text.lines, line)).from ?? 0;
    desk.showAnchor(uri, start);
    const page = desk.panes.at(uri, "page");
    page?.scrollTo(page.topOfOffset(start) ?? 0);
  };
  return (
    <div className="far-face" data-live-page={hasLivePage || undefined}>
      <div className="far-text" style={{ transform: `scale(${scale})`, width: `${100 / scale}%` }}>
        <button
          type="button"
          className="far-name"
          onClick={() => {
            desk.activateSheet(uri);
            desk.stage.showUpClose(uri);
          }}
        >
          {name}
          {markCount > 0 && <span className="far-count">{describeMarks(markCount)}</span>}
        </button>
        {distance === "outline" && !hasLivePage && (
          <ul className="outline" aria-label={`What is in ${name}`}>
            {outline.map((entry) => (
              <li key={`${entry.line}-${entry.name}`} data-kind={entry.kind}>
                <button type="button" onClick={() => goToLine(entry.line)}>
                  {entry.name}
                </button>
              </li>
            ))}
            {outline.length === 0 && text && (
              <li className="outline-empty">
                {text.lines === 1 ? "1 line" : `${text.lines} lines`}
              </li>
            )}
          </ul>
        )}
      </div>
      {distance === "overview" && text && !hasLivePage && <LinePicture text={text} />}
    </div>
  );
}
