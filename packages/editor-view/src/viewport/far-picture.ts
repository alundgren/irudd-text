import type { Text } from "@irudd-text/core";
import type { SyntaxLines } from "../syntax/line-states.ts";
import {
  START_STATE,
  TOKEN_KINDS,
  type Language,
  type Token,
  type TokenKind,
} from "../syntax/tokens.ts";
import { gutterColumnsFor } from "./gutter.ts";
import type { VisibleLineRange } from "./visible-range.ts";

interface CachedFontMetrics {
  readonly columnWidth: number;
  readonly ascent: number;
  readonly descent: number;
}

const ONLY_SINGLE_WIDTH = /^[\x20-\x7e]*$/;
const PREVIEW_STATE_CONTEXT_LINES = 30;
const TOKEN_CLASS_PREFIX = "irudd-tok-";
const cachedTokenColours = new WeakMap<Document, ReadonlyMap<TokenKind, string>>();
const cachedFontMetrics = new Map<string, CachedFontMetrics>();
const observedFontDocuments = new WeakSet<Document>();

function watchDocumentFonts(doc: Document): void {
  if (observedFontDocuments.has(doc) || !doc.fonts) {
    return;
  }
  observedFontDocuments.add(doc);
  doc.fonts.addEventListener?.("loadingdone", () => {
    cachedFontMetrics.clear();
  });
}

function isFontLoaded(doc: Document, font: string): boolean {
  if (!doc.fonts || typeof doc.fonts.check !== "function") {
    return true;
  }
  try {
    return doc.fonts.check(font);
  } catch {
    return true;
  }
}

function metricsFor(
  doc: Document,
  context: CanvasRenderingContext2D,
  font: string,
): CachedFontMetrics {
  watchDocumentFonts(doc);
  const cached = cachedFontMetrics.get(font);
  if (cached) {
    return cached;
  }
  const columnWidth = context.measureText("0".repeat(100)).width / 100;
  const { fontBoundingBoxAscent, fontBoundingBoxDescent } = context.measureText("0");
  const metrics: CachedFontMetrics = {
    columnWidth,
    ascent: fontBoundingBoxAscent,
    descent: fontBoundingBoxDescent,
  };
  if (columnWidth > 0 && isFontLoaded(doc, font)) {
    cachedFontMetrics.set(font, metrics);
  }
  return metrics;
}

export interface FarPictureOptions {
  readonly text: Text;
  readonly range: VisibleLineRange;
  readonly syntax: SyntaxLines | undefined;
  readonly lineHeight: number;
  readonly resolution: number;
}

export interface TextPictureOptions {
  readonly text: Text;
  readonly firstLine: number;
  readonly lastLine: number;
  readonly syntax?: SyntaxLines | undefined;
  readonly language?: Language | undefined;
  readonly lineHeight: number;
  readonly resolution: number;
  readonly width: number;
  readonly scrollLeft?: number | undefined;
  readonly cssScale?: number | undefined;
}

interface Pen {
  readonly context: CanvasRenderingContext2D;
  readonly columnWidth: number;
  readonly ascent: number;
  readonly descent: number;
  readonly textLeft: number;
  readonly tab: string;
  readonly ink: string;
  readonly colours: ReadonlyMap<TokenKind, string>;
}

function coloursFor(host: HTMLElement): ReadonlyMap<TokenKind, string> {
  const doc = host.ownerDocument;
  const cached = cachedTokenColours.get(doc);
  if (cached) {
    return cached;
  }
  const probe = doc.createElement("span");
  probe.style.display = "none";
  host.appendChild(probe);
  const colours = new Map<TokenKind, string>();
  for (const kind of TOKEN_KINDS) {
    probe.className = `${TOKEN_CLASS_PREFIX}${kind}`;
    colours.set(kind, getComputedStyle(probe).color);
  }
  probe.remove();
  if (host.isConnected && [...colours.values()].some((colour) => colour !== "")) {
    cachedTokenColours.set(doc, colours);
  }
  return colours;
}

function preparePen(
  canvas: HTMLCanvasElement,
  host: HTMLElement,
  text: Text,
  resolution: number,
  scrolledLeft: number,
): Pen | undefined {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return undefined;
  }
  const style = getComputedStyle(host);
  context.setTransform(resolution, 0, 0, resolution, -scrolledLeft * resolution, 0);
  const font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.font = font;
  const { columnWidth, ascent, descent } = metricsFor(host.ownerDocument, context, font);
  return {
    context,
    columnWidth,
    ascent,
    descent,
    textLeft: gutterColumnsFor(text.lines) * columnWidth,
    tab: " ".repeat(Number(style.tabSize) || 1),
    ink: style.color,
    colours: coloursFor(host),
  };
}

function tokenizeVisibleLines(
  text: Text,
  firstLine: number,
  lastLine: number,
  language: Language,
): ReadonlyMap<number, readonly Token[]> {
  const tokensByLine = new Map<number, readonly Token[]>();
  const start = Math.max(1, firstLine - PREVIEW_STATE_CONTEXT_LINES);
  let state = START_STATE;
  for (let line = start; line <= lastLine; line++) {
    const result = language.tokenizeLine(text.line(line).text, state);
    state = result.stateAfter;
    if (line >= firstLine) {
      tokensByLine.set(line, result.tokens);
    }
  }
  return tokensByLine;
}

export function drawTextPicture(
  canvas: HTMLCanvasElement,
  host: HTMLElement,
  options: TextPictureOptions,
): void {
  const { text, firstLine, lastLine, syntax, language, lineHeight, resolution, width } = options;
  const scrollLeft = options.scrollLeft ?? 0;
  const clampedFirst = Math.max(1, Math.min(text.lines, firstLine));
  const clampedLast = Math.max(clampedFirst, Math.min(text.lines, lastLine));
  const height = (clampedLast - clampedFirst + 1) * lineHeight;
  const cssScale = options.cssScale ?? 1;
  canvas.width = Math.max(1, Math.ceil(width * resolution));
  canvas.height = Math.max(1, Math.ceil(height * resolution));
  canvas.style.width = `${width * cssScale}px`;
  canvas.style.height = `${height * cssScale}px`;
  const pen = preparePen(canvas, host, text, resolution, scrollLeft);
  if (!pen) {
    return;
  }
  const baseline = (lineHeight + pen.ascent - pen.descent) / 2;
  const localTokens =
    !syntax && language ? tokenizeVisibleLines(text, clampedFirst, clampedLast, language) : null;
  for (let line = clampedFirst; line <= clampedLast; line++) {
    const y = (line - clampedFirst) * lineHeight + baseline;
    const tokens = syntax?.tokensOfLine(text, line) ?? localTokens?.get(line) ?? [];
    drawNumber(pen, line, y);
    drawLine(pen, text.line(line).text, tokens, y);
  }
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
    if (this.drawn.length > 0 || this.canvas.width > 0 || this.canvas.height > 0) {
      this.drawn = [];
      this.canvas.style.display = "none";
      this.canvas.width = 0;
      this.canvas.height = 0;
    }
  }

  show(options: FarPictureOptions): void {
    const { text, range, syntax, lineHeight, resolution } = options;
    const { clientWidth: width, scrollLeft } = this.host;
    const first = range.firstVisibleLine;
    const last = range.lastVisibleLine;
    const next = [text, first, last, lineHeight, resolution, width, scrollLeft];
    if (next.every((part, index) => part === this.drawn[index])) {
      return;
    }
    this.drawn = next;
    this.canvas.style.display = "block";
    this.canvas.style.left = `${scrollLeft}px`;
    this.canvas.style.top = `${(first - 1) * lineHeight}px`;
    drawTextPicture(this.canvas, this.host, {
      text,
      firstLine: first,
      lastLine: last,
      syntax,
      lineHeight,
      resolution,
      width,
      scrollLeft,
    });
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
