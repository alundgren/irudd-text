import type { ChangeSet, Text } from "@irudd-text/core";
import { START_STATE, type Language, type Token } from "./tokens.ts";

const MAX_LINES_READ_AHEAD = 20_000;
const MAX_CONVERGE_LINES = 64;

export class SyntaxLines {
  private readonly language: Language;
  private stateBeforeLine: string[] = [START_STATE];
  private readonly tokensByLine = new Map<number, readonly Token[]>();
  private lastLineCount = 0;

  constructor(language: Language) {
    this.language = language;
  }

  textChanged(text: Text, change: ChangeSet | undefined): void {
    const changes = change?.toChanges();
    const firstChange = changes?.[0];
    if (!firstChange) {
      this.reset(text.lines);
      return;
    }
    const firstChangedLine = text.lineAt(Math.min(text.length, firstChange.from)).number;
    const lineDelta = this.lastLineCount > 0 ? text.lines - this.lastLineCount : 0;
    const isSingleLineEdit =
      lineDelta === 0 &&
      changes.length === 1 &&
      !firstChange.insert.includes("\n") &&
      firstChangedLine <= this.stateBeforeLine.length;
    this.lastLineCount = text.lines;
    if (!isSingleLineEdit) {
      this.truncateFrom(firstChangedLine);
      return;
    }
    this.convergeFrom(text, firstChangedLine);
  }

  tokensOfLine(text: Text, lineNumber: number): readonly Token[] {
    this.lastLineCount = text.lines;
    const known = this.tokensByLine.get(lineNumber);
    if (known) {
      return known;
    }
    this.readUpTo(text, lineNumber);
    const { tokens } = this.language.tokenizeLine(
      text.line(lineNumber).text,
      this.stateBeforeLine[lineNumber - 1] ?? START_STATE,
    );
    this.tokensByLine.set(lineNumber, tokens);
    return tokens;
  }

  private reset(lineCount: number): void {
    this.stateBeforeLine.length = 1;
    this.tokensByLine.clear();
    this.lastLineCount = lineCount;
  }

  private truncateFrom(firstChangedLine: number): void {
    this.stateBeforeLine.length = Math.min(this.stateBeforeLine.length, firstChangedLine);
    for (const lineNumber of this.tokensByLine.keys()) {
      if (lineNumber >= firstChangedLine) {
        this.tokensByLine.delete(lineNumber);
      }
    }
  }

  private convergeFrom(text: Text, startLine: number): void {
    const cachedCount = this.stateBeforeLine.length;
    const limit = Math.min(text.lines, startLine + MAX_CONVERGE_LINES - 1);
    let line = startLine;
    let state = this.stateBeforeLine[line - 1] ?? START_STATE;
    while (line <= limit) {
      const { tokens, stateAfter } = this.language.tokenizeLine(text.line(line).text, state);
      if (line === startLine || this.tokensByLine.has(line)) {
        this.tokensByLine.set(line, tokens);
      }
      if (line >= cachedCount) {
        return;
      }
      if (this.stateBeforeLine[line] === stateAfter) {
        return;
      }
      this.stateBeforeLine[line] = stateAfter;
      state = stateAfter;
      line++;
    }
    if (line <= text.lines) {
      this.truncateFrom(line);
    }
  }

  private readUpTo(text: Text, lineNumber: number): void {
    if (lineNumber - this.stateBeforeLine.length > MAX_LINES_READ_AHEAD) {
      return;
    }
    while (this.stateBeforeLine.length < lineNumber) {
      const previousLine = this.stateBeforeLine.length;
      const before = this.stateBeforeLine[previousLine - 1] ?? START_STATE;
      this.stateBeforeLine.push(
        this.language.tokenizeLine(text.line(previousLine).text, before).stateAfter,
      );
    }
  }
}
