import { createSeededRandom, type SeededRandom } from "./seeded-random.ts";

export const SESSION_FUZZ_FILE_COUNT = 2;

interface ClockAdvance {
  readonly clockAdvanceMs: number;
}

export type SessionFuzzAction = ClockAdvance &
  (
    | { readonly kind: "deliver"; readonly laneFraction: number }
    | {
        readonly kind: "deliverNamed";
        readonly label: string;
        readonly onlyIfReady?: boolean | undefined;
      }
    | { readonly kind: "settleEverything" }
    | { readonly kind: "humanType"; readonly positionFraction: number; readonly newline: boolean }
    | { readonly kind: "compositionStart" | "compositionEnd" | "editorReportsViewport" }
    | { readonly kind: "humanMenu"; readonly menu: "save" | "undo" | "redo" | "new" }
    | {
        readonly kind: "humanResolveConflict";
        readonly resolution: "keep_buffer" | "reload_disk";
      }
    | {
        readonly kind: "agentEdit";
        readonly file: number;
        readonly positionFraction: number;
        readonly asLineMatch: boolean;
      }
    | { readonly kind: "agentOpen"; readonly file: number; readonly line: number }
    | { readonly kind: "agentSave"; readonly file: number }
    | { readonly kind: "externalWrite"; readonly file: number; readonly content: string }
  );

type ActionKind = Exclude<SessionFuzzAction["kind"], "deliverNamed">;

const ACTION_WEIGHTS: readonly (readonly [ActionKind, number])[] = [
  ["deliver", 90],
  ["settleEverything", 3],
  ["humanType", 30],
  ["editorReportsViewport", 6],
  ["compositionStart", 3],
  ["compositionEnd", 5],
  ["humanMenu", 16],
  ["humanResolveConflict", 5],
  ["agentEdit", 10],
  ["agentOpen", 3],
  ["agentSave", 4],
  ["externalWrite", 5],
];
const TOTAL_ACTION_WEIGHT = ACTION_WEIGHTS.reduce((total, [, weight]) => total + weight, 0);

const MENU_CHOICES = ["save", "save", "save", "undo", "undo", "redo", "new"] as const;
const DISK_CONTENTS = ["", "one\ntwo\nthree\n", "alpha\nbeta\n", "one\r\ntwo\r\n"] as const;
const CLOCK_ADVANCES_MS = [0, 200, 1_500] as const;
const NEWLINE_CHANCE = 0.15;
const LINE_MATCH_CHANCE = 0.5;
const MAX_JUMP_LINE = 4;

function pickActionKind(random: SeededRandom): ActionKind {
  let remaining = random.fraction() * TOTAL_ACTION_WEIGHT;
  for (const [kind, weight] of ACTION_WEIGHTS) {
    remaining -= weight;
    if (remaining < 0) {
      return kind;
    }
  }
  return "deliver";
}

function generateAction(random: SeededRandom): SessionFuzzAction {
  const kind = pickActionKind(random);
  const clockAdvanceMs = random.pick(CLOCK_ADVANCES_MS);
  const file = random.integerBelow(SESSION_FUZZ_FILE_COUNT);
  switch (kind) {
    case "deliver":
      return { kind, clockAdvanceMs, laneFraction: random.fraction() };
    case "humanType":
      return {
        kind,
        clockAdvanceMs,
        positionFraction: random.fraction(),
        newline: random.chance(NEWLINE_CHANCE),
      };
    case "humanMenu":
      return { kind, clockAdvanceMs, menu: random.pick(MENU_CHOICES) };
    case "humanResolveConflict":
      return {
        kind,
        clockAdvanceMs,
        resolution: random.chance(0.5) ? "keep_buffer" : "reload_disk",
      };
    case "agentEdit":
      return {
        kind,
        clockAdvanceMs,
        file,
        positionFraction: random.fraction(),
        asLineMatch: random.chance(LINE_MATCH_CHANCE),
      };
    case "agentOpen":
      return { kind, clockAdvanceMs, file, line: 1 + random.integerBelow(MAX_JUMP_LINE) };
    case "agentSave":
      return { kind, clockAdvanceMs, file };
    case "externalWrite":
      return { kind, clockAdvanceMs, file, content: random.pick(DISK_CONTENTS) };
    default:
      return { kind, clockAdvanceMs };
  }
}

export function generateSessionActions(
  seed: number,
  stepCount: number,
): readonly SessionFuzzAction[] {
  const random = createSeededRandom(seed);
  return Array.from({ length: stepCount }, () => generateAction(random));
}
