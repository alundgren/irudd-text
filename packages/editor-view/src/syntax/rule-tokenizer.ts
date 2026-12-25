import { START_STATE, type Language, type Token, type TokenKind } from "./tokens.ts";

export interface TokenRule {
  readonly pattern: RegExp;
  readonly kind?: TokenKind | undefined;
  readonly goTo?: string | undefined;
}

export type RuleStates = Readonly<Record<string, readonly TokenRule[]>>;

const MAX_COLOURED_LINE_LENGTH = 5_000;

function sticky(rule: TokenRule): TokenRule {
  const flags = rule.pattern.flags.replace("g", "");
  return { ...rule, pattern: new RegExp(rule.pattern.source, `${flags}y`) };
}

function addToken(tokens: Token[], from: number, to: number, kind: TokenKind | undefined): void {
  const last = tokens.at(-1);
  if (kind === undefined || to <= from) {
    return;
  }
  if (last && last.kind === kind && last.to === from) {
    tokens[tokens.length - 1] = { from: last.from, to, kind };
  } else {
    tokens.push({ from, to, kind });
  }
}

export function createRuleLanguage(
  name: string,
  states: RuleStates,
  defaultKinds: Readonly<Record<string, TokenKind>> = {},
): Language {
  const stickyStates = Object.fromEntries(
    Object.entries(states).map(([state, rules]) => [state, rules.map(sticky)]),
  );
  return {
    name,
    tokenizeLine: (line, stateBefore) => {
      const tokens: Token[] = [];
      let state = stateBefore;
      const end = Math.min(line.length, MAX_COLOURED_LINE_LENGTH);
      for (let position = 0; position < end;) {
        const start = position;
        const stateAtStart = state;
        const rules = stickyStates[state];
        let matched: TokenRule | undefined;
        if (rules) {
          for (let index = 0; index < rules.length; index++) {
            const rule = rules[index]!;
            rule.pattern.lastIndex = start;
            const match = rule.pattern.exec(line);
            const length = match?.[0].length ?? 0;
            if (length > 0) {
              position = start + length;
              matched = rule;
              break;
            }
          }
        }
        if (matched) {
          state = matched.goTo ?? state;
        } else {
          position = start + 1;
        }
        addToken(tokens, start, position, matched?.kind ?? defaultKinds[stateAtStart]);
      }
      return { tokens, stateAfter: state };
    },
  };
}

export const PLAIN_TEXT: Language = {
  name: "text",
  tokenizeLine: () => ({ tokens: [], stateAfter: START_STATE }),
};
