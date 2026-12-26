import { PLAIN_TEXT, createRuleLanguage, type TokenRule } from "./rule-tokenizer.ts";
import type { Language } from "./tokens.ts";

const WHITESPACE: TokenRule = { pattern: /[ \t]+/ };
const NUMBER: TokenRule = {
  pattern: /\b(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?)n?\b/i,
  kind: "number",
};
const WORD: TokenRule = { pattern: /[\p{L}_$][\p{L}\p{N}_$]*/u };
const DOUBLE_QUOTED: TokenRule = { pattern: /"(?:[^"\\]|\\.)*"?/, kind: "string" };
const SINGLE_QUOTED: TokenRule = { pattern: /'(?:[^'\\]|\\.)*'?/, kind: "string" };
const SCRIPT_KEYWORD: TokenRule = {
  pattern:
    /\b(?:abstract|as|async|await|break|case|catch|class|const|continue|debugger|declare|default|delete|do|else|enum|export|extends|false|finally|for|from|function|get|if|implements|import|in|instanceof|interface|is|keyof|let|namespace|new|null|of|private|protected|public|readonly|return|satisfies|set|static|super|switch|this|throw|true|try|type|typeof|undefined|var|void|while|with|yield)\b(?!\s*:)/,
  kind: "keyword",
};
const CALLED_NAME: TokenRule = { pattern: /[\p{L}_$][\p{L}\p{N}_$]*(?=\s*\()/u, kind: "name" };

const SCRIPT = createRuleLanguage(
  "script",
  {
    "": [
      WHITESPACE,
      { pattern: /\/\/.*/, kind: "comment" },
      { pattern: /\/\*/, kind: "comment", goTo: "comment" },
      { pattern: /`/, kind: "string", goTo: "template" },
      DOUBLE_QUOTED,
      SINGLE_QUOTED,
      { pattern: /\.[\p{L}_$][\p{L}\p{N}_$]*(?!\s*\(|[\p{L}\p{N}_$])/u },
      SCRIPT_KEYWORD,
      CALLED_NAME,
      NUMBER,
      WORD,
    ],
    comment: [
      { pattern: /\*\//, kind: "comment", goTo: "" },
      { pattern: /[^*]+|\*/, kind: "comment" },
    ],
    template: [
      { pattern: /`/, kind: "string", goTo: "" },
      { pattern: /\$\{[^}]*\}/ },
      { pattern: /[^`\\$]+|\\.|\$/, kind: "string" },
    ],
  },
  { comment: "comment", template: "string" },
);

const JSON_LANGUAGE = createRuleLanguage("json", {
  "": [
    WHITESPACE,
    { pattern: /"(?:[^"\\]|\\.)*"(?=\s*:)/, kind: "name" },
    DOUBLE_QUOTED,
    { pattern: /\/\/.*/, kind: "comment" },
    { pattern: /\b(?:true|false|null)\b/, kind: "keyword" },
    NUMBER,
  ],
});

const STYLE = createRuleLanguage("style", {
  "": [
    { pattern: /\/\*/, kind: "comment", goTo: "comment" },
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    { pattern: /@[\w-]+/, kind: "keyword" },
    { pattern: /\{/, goTo: "block" },
    { pattern: /[^{"'@/]+/, kind: "name" },
  ],
  block: [
    { pattern: /\/\*/, kind: "comment", goTo: "comment-in-block" },
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    { pattern: /\}/, goTo: "" },
    { pattern: /[-\w]+(?=\s*:)/, kind: "attribute" },
    { pattern: /#[\da-f]{3,8}\b|-?\d+(?:\.\d+)?[a-z%]*/i, kind: "number" },
    { pattern: /[-\w]+(?=\()/, kind: "name" },
    { pattern: /[-\w]+/ },
  ],
  comment: [
    { pattern: /\*\//, kind: "comment", goTo: "" },
    { pattern: /[^*]+|\*/, kind: "comment" },
  ],
  "comment-in-block": [
    { pattern: /\*\//, kind: "comment", goTo: "block" },
    { pattern: /[^*]+|\*/, kind: "comment" },
  ],
});

const MARKUP = createRuleLanguage("markup", {
  "": [
    { pattern: /<!--/, kind: "comment", goTo: "comment" },
    { pattern: /<!?\/?[\w:-]+/, kind: "tag", goTo: "tag" },
    { pattern: /&[#\w]+;/, kind: "number" },
    { pattern: /[^<&]+/ },
  ],
  tag: [
    { pattern: /\/?>/, kind: "tag", goTo: "" },
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    { pattern: /[^\s=/>"']+/, kind: "attribute" },
  ],
  comment: [
    { pattern: /-->/, kind: "comment", goTo: "" },
    { pattern: /[^-]+|-/, kind: "comment" },
  ],
});

const MARKDOWN_INLINE: readonly TokenRule[] = [
  { pattern: /`[^`]+`/, kind: "string" },
  { pattern: /\*\*[^*]+\*\*|__[^_]+__/, kind: "strong" },
  { pattern: /!?\[[^\]]*\]\([^)]*\)/, kind: "link" },
  { pattern: /https?:\/\/[^\s)>]+/, kind: "link" },
  { pattern: /[\p{L}\p{N}]+/u },
];
const markdownText = createRuleLanguage("markdown", { "": MARKDOWN_INLINE });
const FENCE_PATTERN = /^\s*(`{3,}|~{3,})\s*([\w-]*)/;

const MARKDOWN: Language = {
  name: "markdown",
  tokenizeLine: (line, stateBefore) => {
    const fence = FENCE_PATTERN.exec(line);
    const wholeLine = { from: 0, to: line.length };
    if (fence) {
      const isClosing = stateBefore !== "";
      return {
        tokens: [{ ...wholeLine, kind: "comment" }],
        stateAfter: isClosing ? "" : `fence:${fence[2]}:`,
      };
    }
    if (stateBefore !== "") {
      const [, languageName = "", ...innerState] = stateBefore.split(":");
      const inner = languageForName(`x.${languageName}`).tokenizeLine(line, innerState.join(":"));
      return {
        tokens: inner.tokens,
        stateAfter: `fence:${languageName}:${inner.stateAfter}`,
      };
    }
    if (/^#{1,6}\s/.test(line)) {
      return { tokens: [{ ...wholeLine, kind: "heading" }], stateAfter: "" };
    }
    const marker = /^\s*(?:[-*+]|\d+[.)]|>)\s/.exec(line)?.[0].length ?? 0;
    const { tokens } = markdownText.tokenizeLine(line, "");
    return {
      tokens:
        marker > 0
          ? [
              { from: 0, to: marker, kind: "keyword" },
              ...tokens.filter((token) => token.from >= marker),
            ]
          : tokens,
      stateAfter: "",
    };
  },
};

const HASH_COMMENTED = createRuleLanguage("config", {
  "": [
    WHITESPACE,
    { pattern: /#.*/, kind: "comment" },
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    { pattern: /[\w.-]+(?=\s*[:=])/, kind: "name" },
    {
      pattern:
        /\b(?:True|False|None|true|false|null|and|as|class|def|do|done|echo|elif|else|esac|export|fi|for|from|function|if|import|in|is|lambda|local|not|or|pass|raise|return|then|try|while|with|yield)\b/,
      kind: "keyword",
    },
    CALLED_NAME,
    NUMBER,
    WORD,
  ],
});

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, Language>> = {
  ...Object.fromEntries(
    ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "typescript", "javascript"].map(
      (extension) => [extension, SCRIPT],
    ),
  ),
  ...Object.fromEntries(["json", "jsonc", "json5"].map((extension) => [extension, JSON_LANGUAGE])),
  ...Object.fromEntries(["css", "scss", "less"].map((extension) => [extension, STYLE])),
  ...Object.fromEntries(
    ["html", "htm", "xml", "svg", "vue", "svelte"].map((extension) => [extension, MARKUP]),
  ),
  ...Object.fromEntries(["md", "markdown", "mdx"].map((extension) => [extension, MARKDOWN])),
  ...Object.fromEntries(
    ["py", "sh", "bash", "yml", "yaml", "toml", "ini", "env"].map((extension) => [
      extension,
      HASH_COMMENTED,
    ]),
  ),
};

export function languageForName(fileName: string): Language {
  const extension = fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase();
  return LANGUAGE_BY_EXTENSION[extension] ?? PLAIN_TEXT;
}
