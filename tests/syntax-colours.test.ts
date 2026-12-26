import { describe, expect, it, vi } from "vite-plus/test";
import { RopeText, createChangeSet } from "@irudd-text/core";
import { SyntaxLines, languageForName } from "@irudd-text/editor-view";

function colour(fileName: string, content: string): readonly string[] {
  const text = RopeText.of(content);
  const syntax = new SyntaxLines(languageForName(fileName));
  return Array.from({ length: text.lines }, (_, index) => {
    const line = text.line(index + 1).text;
    return syntax
      .tokensOfLine(text, index + 1)
      .map((token) => `${token.kind}:${line.slice(token.from, token.to)}`)
      .join(" ");
  });
}

describe("colours in text", () => {
  it("colours scripts, including comments and template strings over several lines", () => {
    expect(colour("a.ts", "const a = run(1); // go\n/* one\ntwo */ return `x\ny` + 2")).toEqual([
      "keyword:const name:run number:1 comment:// go",
      "comment:/* one",
      "comment:two */ keyword:return string:`x",
      "string:y` number:2",
    ]);
  });

  it("does not colour property names that look like keywords", () => {
    expect(colour("a.ts", "options.default = { type: 1 }")).toEqual(["number:1"]);
  });

  it("colours Markdown and the code inside its fences", () => {
    expect(colour("a.md", "# Title\n- **bold** and `code`\n```ts\nreturn 1\n```\nplain")).toEqual([
      "heading:# Title",
      "keyword:-  strong:**bold** string:`code`",
      "comment:```ts",
      "keyword:return number:1",
      "comment:```",
      "",
    ]);
  });

  it("colours JSON, CSS and HTML", () => {
    expect(colour("a.json", '{ "a": "b", "c": true }')).toEqual([
      'name:"a" string:"b" name:"c" keyword:true',
    ]);
    expect(colour("a.css", ".a {\n  color: #fff;\n}")).toEqual([
      "name:.a ",
      "attribute:color number:#fff",
      "",
    ]);
    expect(colour("a.html", '<p class="x">Hi</p>')).toEqual([
      'tag:<p attribute:class string:"x" tag:></p>'.replace("></p>", "> tag:</p>"),
    ]);
  });

  it("updates later lines when a comment is opened above them", () => {
    const syntax = new SyntaxLines(languageForName("a.ts"));
    const before = RopeText.of("one\nreturn");
    expect(syntax.tokensOfLine(before, 2)[0]?.kind).toBe("keyword");
    const change = createChangeSet(before.length, [{ from: 0, to: 0, insert: "/*" }]);
    const after = before.apply(change);
    syntax.textChanged(after, change);
    expect(syntax.tokensOfLine(after, 2)[0]?.kind).toBe("comment");
  });

  it("recolours every replaced line on a same-line-count multiline paste", () => {
    const syntax = new SyntaxLines(languageForName("a.ts"));
    const before = RopeText.of("const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;");
    for (let line = 1; line <= before.lines; line++) {
      syntax.tokensOfLine(before, line);
    }
    const replacement = "const x = 1;\n// note\nreturn 'ok';";
    const endOfLine3 = before.line(3).to;
    const change = createChangeSet(before.length, [
      { from: 0, to: endOfLine3, insert: replacement },
    ]);
    const after = before.apply(change);
    syntax.textChanged(after, change);

    const fresh = new SyntaxLines(languageForName("a.ts"));
    for (let line = 1; line <= after.lines; line++) {
      expect(syntax.tokensOfLine(after, line)).toEqual(fresh.tokensOfLine(after, line));
    }
  });

  it("bounds work when opening a block comment at the top of a large file", () => {
    const syntax = new SyntaxLines(languageForName("a.ts"));
    const before = RopeText.of(
      Array.from({ length: 5_000 }, (_, i) => `const v${i} = ${i};`).join("\n"),
    );
    syntax.tokensOfLine(before, 5_000);
    const change = createChangeSet(before.length, [{ from: 0, to: 0, insert: "/*" }]);
    const after = before.apply(change);
    const readLine = vi.spyOn(after, "line");
    syntax.textChanged(after, change);
    expect(readLine.mock.calls.length).toBeLessThan(100);
    readLine.mockRestore();
    expect(syntax.tokensOfLine(after, 2)[0]?.kind).toBe("comment");
    expect(syntax.tokensOfLine(after, 5_000)[0]?.kind).toBe("comment");
  });

  it("leaves unknown files plain", () => {
    expect(colour("notes.txt", "return 1")).toEqual([""]);
  });
});
