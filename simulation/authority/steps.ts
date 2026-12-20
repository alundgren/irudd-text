import type { StructuredBufferEdit } from "@irudd-text/authority";
import { createSeededRandom, type SeededRandom } from "../engine/seeded-random.ts";

export const AUTHORITY_WORLD_FILE_COUNT = 2;
export const MAX_REVISIONS_BEHIND = 3;

export type StepActor = "human" | "agent";
export type DiskWritePayload = string | readonly number[];

interface ClockAdvance {
  readonly clockAdvanceMs: number;
}

interface TextEdit {
  readonly file: number;
  readonly positionFraction: number;
  readonly deleteLength: number;
  readonly insert: string;
  readonly revisionsBehind: number;
}

export type AuthorityStep = ClockAdvance &
  (
    | { readonly kind: "open"; readonly file: number }
    | { readonly kind: "close"; readonly file: number }
    | ({
        readonly kind: "humanEdit";
        readonly groupable: boolean;
        readonly atCaret: boolean;
      } & TextEdit)
    | ({
        readonly kind: "agentEdit";
        readonly useStaleLoadId: boolean;
        readonly asLineMatch: boolean;
      } & TextEdit)
    | { readonly kind: "undo" | "redo"; readonly file: number; readonly actor: StepActor }
    | { readonly kind: "save"; readonly file: number; readonly force: boolean }
    | { readonly kind: "externalWrite"; readonly file: number; readonly content: DiskWritePayload }
    | { readonly kind: "syncFromDisk"; readonly file: number }
    | {
        readonly kind: "resolveConflict";
        readonly file: number;
        readonly resolution: "keep_buffer" | "reload_disk";
      }
    | { readonly kind: "restart" }
  );

type StepKind = AuthorityStep["kind"];

const STEP_WEIGHTS: readonly (readonly [StepKind, number])[] = [
  ["open", 12],
  ["close", 3],
  ["humanEdit", 22],
  ["agentEdit", 12],
  ["undo", 8],
  ["redo", 5],
  ["save", 10],
  ["externalWrite", 10],
  ["syncFromDisk", 10],
  ["resolveConflict", 8],
  ["restart", 3],
];
const TOTAL_STEP_WEIGHT = STEP_WEIGHTS.reduce((total, [, weight]) => total + weight, 0);

const DISK_CONTENTS: readonly DiskWritePayload[] = [
  "",
  "a\n",
  "b\n",
  "a\nb\n",
  "ab",
  "a\r\nb\r\n",
  "a\uFFFDb",
  [0x61, 0x00, 0x62],
  [0x61, 0xff, 0x62],
];
const INSERTED_TEXTS = ["a", "b", "\n", "ab", " ", ""] as const;
const CLOCK_ADVANCES_MS = [0, 200, 1_500] as const;
const MAX_DELETE_LENGTH = 2;
const STALE_REVISION_CHANCE = 0.3;
const STALE_LOAD_ID_CHANCE = 0.15;
const LINE_MATCH_CHANCE = 0.4;
const FORCE_SAVE_CHANCE = 0.15;
const GROUPABLE_TYPING_CHANCE = 0.7;
const TYPING_AT_CARET_CHANCE = 0.5;
const AGENT_ACTS_CHANCE = 0.4;
const FIRST_FILE_CHANCE = 0.75;

function pickStepKind(random: SeededRandom): StepKind {
  let remaining = random.fraction() * TOTAL_STEP_WEIGHT;
  for (const [kind, weight] of STEP_WEIGHTS) {
    remaining -= weight;
    if (remaining < 0) {
      return kind;
    }
  }
  return "humanEdit";
}

function generateTextEdit(random: SeededRandom, file: number): TextEdit {
  return {
    file,
    positionFraction: random.fraction(),
    deleteLength: random.integerBelow(MAX_DELETE_LENGTH + 1),
    insert: random.pick(INSERTED_TEXTS),
    revisionsBehind: random.chance(STALE_REVISION_CHANCE)
      ? 1 + random.integerBelow(MAX_REVISIONS_BEHIND)
      : 0,
  };
}

function generateStep(random: SeededRandom): AuthorityStep {
  const kind = pickStepKind(random);
  const file = random.chance(FIRST_FILE_CHANCE)
    ? 0
    : 1 + random.integerBelow(AUTHORITY_WORLD_FILE_COUNT - 1);
  const clockAdvanceMs = random.pick(CLOCK_ADVANCES_MS);
  switch (kind) {
    case "humanEdit":
      return {
        kind,
        clockAdvanceMs,
        groupable: random.chance(GROUPABLE_TYPING_CHANCE),
        atCaret: random.chance(TYPING_AT_CARET_CHANCE),
        ...generateTextEdit(random, file),
      };
    case "agentEdit":
      return {
        kind,
        clockAdvanceMs,
        useStaleLoadId: random.chance(STALE_LOAD_ID_CHANCE),
        asLineMatch: random.chance(LINE_MATCH_CHANCE),
        ...generateTextEdit(random, file),
      };
    case "undo":
    case "redo":
      return {
        kind,
        clockAdvanceMs,
        file,
        actor: random.chance(AGENT_ACTS_CHANCE) ? "agent" : "human",
      };
    case "save":
      return { kind, clockAdvanceMs, file, force: random.chance(FORCE_SAVE_CHANCE) };
    case "externalWrite":
      return { kind, clockAdvanceMs, file, content: random.pick(DISK_CONTENTS) };
    case "resolveConflict":
      return {
        kind,
        clockAdvanceMs,
        file,
        resolution: random.chance(0.5) ? "keep_buffer" : "reload_disk",
      };
    case "restart":
      return { kind, clockAdvanceMs };
    default:
      return { kind, clockAdvanceMs, file };
  }
}

export function generateAuthoritySteps(seed: number, stepCount: number): readonly AuthorityStep[] {
  const random = createSeededRandom(seed);
  return Array.from({ length: stepCount }, () => generateStep(random));
}

export function buildAgentEdit(
  baseText: string,
  from: number,
  to: number,
  step: { readonly asLineMatch: boolean; readonly insert: string },
): { readonly edit: StructuredBufferEdit; readonly editedText: string } {
  const lineOccurringOnce = baseText
    .split("\n")
    .find((line) => line.length > 0 && baseText.split(line).length === 2);
  if (step.asLineMatch && lineOccurringOnce !== undefined) {
    const newText = `${lineOccurringOnce}${step.insert}`;
    return {
      edit: { kind: "match", oldText: lineOccurringOnce, newText },
      editedText: baseText.replace(lineOccurringOnce, () => newText),
    };
  }
  const editedText = baseText.slice(0, from) + step.insert + baseText.slice(to);
  return { edit: { kind: "replace", text: editedText }, editedText };
}
