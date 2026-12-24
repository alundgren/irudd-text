import type { Text } from "@irudd-text/core";
import type { SyntaxLines } from "../syntax/line-states.ts";
import { TOKEN_KINDS, type Token, type TokenKind } from "../syntax/tokens.ts";
import { gutterColumnsFor } from "./gutter.ts";
import { highlightNameOf } from "./highlights.ts";
import type { VisibleLineRange } from "./visible-range.ts";

const ONLY_SINGLE_WIDTH = /^[\x20-\x7e]*$/;

export interface FarPictureOptions {
  readonly text: Text;
  readonly range: VisibleLineRange;
  readonly syntax: SyntaxLines | undefined;
  readonly lineHeight: number;
  readonly resolution: number;
}

interface Pen {
  readonly context: CanvasRenderingContext2D;
  readonly columnWidth: number;
  readonly textLeft: number;
  readonly tab: string;
  readonly ink: string;
  readonly colours: ReadonlyMap<TokenKind, string>;
}

export class FarPicture {
  private readonly host: HTMLElement;
  private readonly canvas = document.createElement("canvas");
  private drawn: readonly unknown[] = [];

  constructor(host: HTMLElement, content: HTMLElement) {
    this.host = host;
    this.canvas.style.position = "absolute";
    this.canvas.style.pointerEvents = "none";
    this.canvas.style.display = "none";
    this.canvas.setAttribute("aria-hidden", "true");
    content.appendChild(this.canvas);
  }

  hide(): void {
    if (this.drawn.length > 0) {
      this.drawn = [];
      this.canvas.style.display = "none";
      this.canvas.width = 0;
      this.canvas.height = 0;
    }
  }

  show(options: FarPictureOptions): void {
    const { text, range, lineHeight, resolution } = options;
    const { clientWidth: width, scrollLeft } = this.host;
    const first = range.firstVisibleLine;
    const last = range.lastVisibleLine;
    const next = [text, first, last, lineHeight, resolution, width, scrollLeft];
    if (next.every((part, index) => part === this.drawn[index])) {
      return;
    }
    this.drawn = next;
    const height = (last - first + 1) * lineHeight;
    this.canvas.width = Math.ceil(width * resolution);
    this.canvas.height = Math.ceil(height * resolution);
    this.canvas.style.display = "block";
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.canvas.style.left = `${scrollLeft}px`;
    this.canvas.style.top = `${(first - 1) * lineHeight}px`;
    this.draw(options, scrollLeft);
  }

  private draw({ text, range, syntax, lineHeight, resolution }: FarPictureOptions, left: number) {
    const pen = this.preparePen(text, resolution, left);
    if (!pen) {
      return;
    }
    const { fontBoundingBoxAscent, fontBoundingBoxDescent } = pen.context.measureText("0");
    const baseline = (lineHeight + fontBoundingBoxAscent - fontBoundingBoxDescent) / 2;
    for (let line = range.firstVisibleLine; line <= range.lastVisibleLine; line++) {
      const y = (line - range.firstVisibleLine) * lineHeight + baseline;
      const tokens = syntax?.tokensOfLine(text, line) ?? [];
      drawNumber(pen, line, y);
      drawLine(pen, text.line(line).text, tokens, y);
    }
  }

  private preparePen(text: Text, resolution: number, scrolledLeft: number): Pen | undefined {
    const context = this.canvas.getContext("2d");
    if (!context) {
      return undefined;
    }
    const style = getComputedStyle(this.host);
    context.setTransform(resolution, 0, 0, resolution, -scrolledLeft * resolution, 0);
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const columnWidth = context.measureText("0".repeat(100)).width / 100;
    const colours = new Map(
      TOKEN_KINDS.map((kind) => [
        kind,
        getComputedStyle(this.host, `::highlight(${highlightNameOf(kind)})`).color,
      ]),
    );
    return {
      context,
      columnWidth,
      textLeft: gutterColumnsFor(text.lines) * columnWidth,
      tab: " ".repeat(Number(style.tabSize) || 1),
      ink: style.color,
      colours,
    };
  }
}

function drawNumber(pen: Pen, line: number, y: number): void {
  const { context, columnWidth, textLeft } = pen;
  const digits = String(line);
  context.globalAlpha = 0.6;
  context.fillStyle = pen.ink;
  context.fillText(digits, textLeft - (digits.length + 1) * columnWidth, y);
  context.globalAlpha = 1;
}

function drawLine(pen: Pen, line: string, tokens: readonly Token[], y: number): void {
  const { context, columnWidth, tab, ink, colours } = pen;
  let at = 0;
  let x = pen.textLeft;
  const drawTo = (end: number, colour: string): void => {
    const words = line.slice(at, end).replaceAll("\t", tab);
    if (words.trim().length > 0) {
      context.fillStyle = colour;
      context.fillText(words, x, y);
    }
    x += ONLY_SINGLE_WIDTH.test(words)
      ? words.length * columnWidth
      : context.measureText(words).width;
    at = end;
  };
  for (const token of tokens) {
    if (token.from >= at) {
      drawTo(token.from, ink);
      drawTo(token.to, colours.get(token.kind) ?? ink);
    }
  }
  drawTo(line.length, ink);
}
