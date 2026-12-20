import type { StructuredBufferEdit } from "@irudd-text/authority";
import { createSeededRandom, type SeededRandom } from "../engine/seeded-random.ts";

export const AUTHORITY_WORLD_FILE_COUNT = 2;
export const MAX_REVISIONS_BEHIND = 3;

export type StepActor = "human" | "agent";
export type AgentEditTarget = "whole text" | "one line" | "edited block";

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
        readonly target: AgentEditTarget;
      } & TextEdit)
    | { readonly kind: "undo" | "redo"; readonly file: number; readonly actor: StepActor }
    | { readonly kind: "save"; readonly file: number; readonly force: boolean }
    | { readonly kind: "externalWrite"; readonly file: number; readonly content: string }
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

const DISK_CONTENTS = ["", "a\n", "b\n", "a\nb\n", "ab", "a\r\nb\r\n"] as const;
const INSERTED_TEXTS = ["a", "b", "\n", "ab", " ", ""] as const;
const CLOCK_ADVANCES_MS = [0, 200, 1_500] as const;
const MAX_DELETE_LENGTH = 2;
const STALE_REVISION_CHANCE = 0.3;
const STALE_LOAD_ID_CHANCE = 0.15;
const AGENT_EDIT_TARGETS = ["whole text", "one line", "edited block", "edited block"] as const;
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
        target: random.pick(AGENT_EDIT_TARGETS),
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

export interface ReplacedBlock {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export interface BuiltAgentEdit {
  readonly edit: StructuredBufferEdit;
  readonly editedText: string;
  readonly replacedBlock: ReplacedBlock | undefined;
}

function occurrenceStartingAt(text: string, block: string, start: number): number | undefined {
  let occurrence = 0;
  let searchFrom = 0;
  for (;;) {
    const found = text.indexOf(block, searchFrom);
    if (found < 0 || found > start) {
      return undefined;
    }
    occurrence++;
    if (found === start) {
      return occurrence;
    }
    searchFrom = found + block.length;
  }
}

function blockWithOneNeighbour(
  baseText: string,
  from: number,
  to: number,
  insert: string,
): ReplacedBlock | undefined {
  if (to > from) {
    return { from, to, insert };
  }
  if (from > 0) {
    return { from: from - 1, to: from, insert: `${baseText[from - 1]!}${insert}` };
  }
  return baseText.length > 0 ? { from: 0, to: 1, insert: `${insert}${baseText[0]!}` } : undefined;
}

function matchEditFor(baseText: string, block: ReplacedBlock): BuiltAgentEdit | undefined {
  const oldText = baseText.slice(block.from, block.to);
  const occurrence = occurrenceStartingAt(baseText, oldText, block.from);
  if (occurrence === undefined) {
    return undefined;
  }
  return {
    edit: { kind: "match", oldText, newText: block.insert, occurrence },
    editedText: baseText.slice(0, block.from) + block.insert + baseText.slice(block.to),
    replacedBlock: block,
  };
}

function blockTheAgentTargets(
  baseText: string,
  from: number,
  to: number,
  step: { readonly target: AgentEditTarget; readonly insert: string },
): ReplacedBlock | undefined {
  if (step.target === "edited block") {
    return blockWithOneNeighbour(baseText, from, to, step.insert);
  }
  const lineOccurringOnce = baseText
    .split("\n")
    .find((line) => line.length > 0 && baseText.split(line).length === 2);
  if (step.target === "whole text" || lineOccurringOnce === undefined) {
    return undefined;
  }
  const lineStart = baseText.indexOf(lineOccurringOnce);
  return {
    from: lineStart,
    to: lineStart + lineOccurringOnce.length,
    insert: `${lineOccurringOnce}${step.insert}`,
  };
}

export function buildAgentEdit(
  baseText: string,
  from: number,
  to: number,
  step: { readonly target: AgentEditTarget; readonly insert: string },
): BuiltAgentEdit {
  const block = blockTheAgentTargets(baseText, from, to, step);
  const matchEdit = block && matchEditFor(baseText, block);
  if (matchEdit) {
    return matchEdit;
  }
  const editedText = baseText.slice(0, from) + step.insert + baseText.slice(to);
  return { edit: { kind: "replace", text: editedText }, editedText, replacedBlock: undefined };
}
