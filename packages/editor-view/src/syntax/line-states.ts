import type { ChangeSet, Text } from "@irudd-text/core";
import { START_STATE, type Language, type Token } from "./tokens.ts";

const MAX_LINES_READ_AHEAD = 20_000;

export class SyntaxLines {
  private readonly language: Language;
  private stateBeforeLine: string[] = [START_STATE];
  private readonly tokensByLine = new Map<number, readonly Token[]>();

  constructor(language: Language) {
    this.language = language;
  }

  textChanged(text: Text, change: ChangeSet | undefined): void {
    const firstChange = change?.toChanges()[0];
    if (!firstChange) {
      this.stateBeforeLine.length = 1;
      this.tokensByLine.clear();
      return;
    }
    const firstChangedLine = text.lineAt(Math.min(text.length, firstChange.from)).number;
    this.stateBeforeLine.length = Math.min(this.stateBeforeLine.length, firstChangedLine);
    for (const lineNumber of this.tokensByLine.keys()) {
      if (lineNumber >= firstChangedLine) {
        this.tokensByLine.delete(lineNumber);
      }
    }
  }

  tokensOfLine(text: Text, lineNumber: number): readonly Token[] {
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
