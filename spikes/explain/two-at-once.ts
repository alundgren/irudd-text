import { recordRun, type RecordedStep } from "./record-run.ts";
import { code, lineWith, link, recorded, ROOT, writeWalk } from "./walk-file.ts";

const SCRIPT = "spikes/explain/runs/two-at-once.ts";
const OPERATIONS = "packages/core/src/text/operations.ts";
const REPLICA = "packages/core/src/sync/optimistic-replica.ts";
const BASE = "the cat sat";

type Operation =
  | { kind: "retain"; length: number }
  | { kind: "delete"; length: number }
  | { kind: "insert"; text: string };
interface Cursor {
  index: number;
  offset: number;
}

const MAP = "export function mapOperationLists(";
const LEADING = "function handleLeadingInsertDuringMap(";
const turnWatch = {
  target: "targetOperations[targetCursor.index]",
  other: "otherOperations[otherCursor.index]",
  targetCursor: "targetCursor",
  otherCursor: "otherCursor",
  built: "builder.operations",
  yours: "targetOperations",
  others: "otherOperations",
};
const branch = (name: string, at: string, after: string, watch: Record<string, string>) => ({
  name,
  file: OPERATIONS,
  at,
  after,
  watch,
});

const run = await recordRun({
  script: SCRIPT,
  root: ROOT,
  stops: [
    {
      name: "arrives",
      file: REPLICA,
      at: "let incoming = commit.changeSet;",
      watch: {
        "replica.baseText": "replica.baseText.toString()",
        "replica.displayText": "replica.displayText.toString()",
        "replica.inFlight": "replica.inFlight.changeSet.toChanges()",
        nextBaseText: "nextBaseText.toString()",
        "commit.rev": "commit.rev",
        "commit.changes": "commit.changeSet.toChanges()",
      },
    },
    {
      name: "both moved",
      file: REPLICA,
      at: "nextInFlight = {",
      watch: {
        mappedInFlight: "mappedInFlight.toChanges()",
        incoming: "incoming.toChanges()",
        nextBaseText: "nextBaseText.toString()",
      },
    },
    {
      name: "merged",
      file: REPLICA,
      at: "displayChange: incoming,",
      watch: {
        nextDisplay: "nextDisplay.toString()",
        "replica.displayText": "replica.displayText.toString()",
        incoming: "incoming.toChanges()",
      },
    },
    branch("turn", "const target = targetOperations[", MAP, turnWatch),
    branch("built", "return builder.build();", MAP, {
      built: "builder.operations",
      yours: "targetOperations",
      others: "otherOperations",
    }),
    branch("insert", "builder.insert(target.text);", 'if (target?.kind === "insert") {', {}),
    branch(
      "skip insert",
      "builder.retain(other.text.length);",
      'if (other?.kind === "insert") {',
      {},
    ),
    branch("both keep", 'if (target.kind === "retain") builder.retain(take);', MAP, {
      take: "take",
    }),
    branch("already gone", "advanceCursor(targetCursor, take, target.length);", MAP, {
      take: "take",
      otherKind: "other.kind",
    }),
  ],
});

if (run.neverReached.length > 0) {
  process.stdout.write(`never reached: ${run.neverReached.join(", ")}\n`);
}

const stepsNamed = (name: string): readonly RecordedStep[] =>
  run.steps.filter(({ stop }) => stop === name);

type Tone = "plain" | "lit" | "faint" | "you" | "agent" | "new" | "gone";
interface Part {
  id: string;
  text: string;
  tone: Tone;
}

function cellsOf(
  operations: readonly Operation[],
  text: string,
  inserted: Tone,
  key: string,
  cursor?: Cursor,
): Part[] {
  const cells: Part[] = [];
  let at = 0;
  operations.forEach((operation, index) => {
    if (operation.kind === "insert") {
      const isNow = cursor?.index === index;
      const isDone = cursor !== undefined && index < cursor.index;
      cells.push({
        id: `${key}${index}`,
        text: operation.text,
        tone: isNow ? "lit" : isDone ? "faint" : inserted,
      });
      return;
    }
    const covered = text.slice(at, at + operation.length);
    at += operation.length;
    const usual: Tone = operation.kind === "delete" ? "gone" : "plain";
    const cut = cursor?.index === index ? cursor.offset : 0;
    if (cut > 0) {
      cells.push({ id: `${key}${index} done`, text: covered.slice(0, cut), tone: "faint" });
    }
    const isDone = cursor !== undefined && index < cursor.index;
    cells.push({
      id: `${key}${index}`,
      text: covered.slice(cut),
      tone: isDone ? "faint" : cursor?.index === index ? "lit" : usual,
    });
  });
  return cells;
}

const applied = (operations: readonly Operation[], text: string): string => {
  let at = 0;
  return operations
    .map((operation) => {
      if (operation.kind === "insert") {
        return operation.text;
      }
      at += operation.length;
      return operation.kind === "retain" ? text.slice(at - operation.length, at) : "";
    })
    .join("");
};

interface Turn {
  readonly values: {
    yours: Operation[];
    others: Operation[];
    target?: Operation | "undefined";
    other?: Operation | "undefined";
    targetCursor: Cursor;
    otherCursor: Cursor;
    built: Operation[];
  };
  readonly why: RecordedStep;
  readonly after: Operation[];
}

function turnsOfMaps(): Turn[][] {
  const maps: Turn[][] = [[]];
  let turn: RecordedStep | undefined;
  let why: RecordedStep | undefined;
  const finish = (after: Operation[]): void => {
    if (turn && why) {
      maps.at(-1)!.push({ values: turn.values as never, why, after });
    }
  };
  for (const step of run.steps) {
    if (step.stop === "turn") {
      finish(step.values["built"] as Operation[]);
      turn = step;
      why = undefined;
    } else if (step.stop === "built") {
      finish(step.values["built"] as Operation[]);
      turn = undefined;
      maps.push([]);
    } else if (["insert", "skip insert", "both keep"].includes(step.stop)) {
      why = step;
    } else if (step.stop === "already gone") {
      why ??= step;
    }
  }
  return maps.filter((turns) => turns.length > 0);
}

const quoted = (text: string): string => `“${text.trim()}”`;

function sayTurn(turn: Turn, baseText: string, owner: string) {
  const { target, other, targetCursor, others, otherCursor } = turn.values;
  const startOf = (operations: readonly Operation[], cursor: Cursor): number =>
    operations
      .slice(0, cursor.index)
      .reduce((sum, one) => sum + (one.kind === "insert" ? 0 : one.length), 0) + cursor.offset;
  const take = Number(turn.why.values["take"] ?? 0);
  const at = startOf(others, otherCursor);
  const covered = baseText.slice(at, at + take);
  const targetIs = (kind: string): boolean => typeof target === "object" && target.kind === kind;
  switch (turn.why.stop) {
    case "insert":
      return {
        title: `${owner.replace(/’s$/, "’s change")} adds ${quoted((target as { text: string }).text)}`,
        words: `New text goes straight into the moved change. Nothing in the other change can be in its way, because everything before this point has already been counted.`,
      };
    case "skip insert":
      return {
        title: `Step over ${quoted((other as { text: string }).text)}`,
        words: `This text was put there by the other change. It is in the text now, so the moved change has to count its ${(other as { text: string }).text.length} letter${(other as { text: string }).text.length === 1 ? "" : "s"} as something to leave alone. **This is what moves everything after it.**`,
      };
    case "both keep":
      return targetIs("delete")
        ? {
            title: `Take away ${quoted(covered)}`,
            words: `The other change left this where it was, so it is still there to take away.`,
          }
        : {
            title: `Both leave ${covered.trim() === "" ? "a space" : `“${covered}”`} alone`,
            words: `Neither change touches ${take === 1 ? "this letter" : `these ${take} letters`}, so the moved change leaves ${take === 1 ? "it" : "them"} alone too.`,
          };
    default:
      return {
        title: `${quoted(covered)} is already gone`,
        words: `The other change has already taken this away. There is nothing left to leave alone or to take away, so **nothing is written**. If both had removed the same word, this is where it would have been removed once instead of twice.`,
      };
  }
}

const mapsOfTurns = turnsOfMaps();
const [first, second] = mapsOfTurns;
if (!first || !second) {
  throw new Error("The run did not map both changes.");
}
const arrives = stepsNamed("arrives")[0]!.values;
const moved = stepsNamed("both moved")[0]!.values;
const merged = stepsNamed("merged")[0]!.values;
const agentText = String(arrives["nextBaseText"]);
const yourText = String(arrives["replica.displayText"]);

const stepsOf = (
  turns: readonly Turn[],
  prefix: string,
  part: string,
  names: { target: string; other: string; built: string },
  tones: { target: Tone; other: Tone },
  textAfterOther: string,
  small: boolean,
) =>
  turns.map((turn, index) => {
    const { yours, others, targetCursor, otherCursor } = turn.values;
    const { title, words } = sayTurn(turn, BASE, names.target);
    const isHelper = turn.why.stop.includes("insert");
    return {
      id: `${prefix}-${index + 1}`,
      part,
      title,
      words,
      ...(small ? { small } : {}),
      code: isHelper
        ? code(OPERATIONS, LEADING, 32, turn.why.line)
        : code(
            OPERATIONS,
            "const take = Math.min(target.length",
            "advanceCursor(otherCursor, take",
            turn.why.line,
          ),
      draw: [
        {
          rows: [
            { name: names.target, parts: cellsOf(yours, BASE, tones.target, "t", targetCursor) },
            { name: names.other, parts: cellsOf(others, BASE, tones.other, "o", otherCursor) },
            {
              name: names.built,
              parts: cellsOf(turn.after, textAfterOther, tones.target, "b"),
            },
          ],
        },
      ],
      values: {
        target: turn.values.target,
        other: turn.values.other,
        ...("take" in turn.why.values ? { take: turn.why.values["take"] } : {}),
        targetCursor,
        otherCursor,
        built: turn.after,
      },
    };
  });

const firstChange = first[0]!.values;
const wrong = `${agentText.slice(0, 4)}black cat${agentText.slice(7)}`;
const row = (name: string, text: string, tone: Tone = "plain") => ({
  name,
  parts: [{ id: "all", text, tone }],
});

writeWalk("two-at-once", {
  title: "When you and an agent type at the same moment",
  recorded: recorded(SCRIPT),
  steps: [
    {
      id: "start",
      part: "The problem",
      title: "Two changes to the same text, at the same moment",
      words: `You write “black cat” where it said “cat”. In the same instant an agent changes “the” to “A”. Neither of you has seen what the other did.\n\nYour own letters show at once, without asking anyone. That is why typing never feels slow, and also why there is something to sort out now: **your screen and the shared text have gone different ways.**`,
      code: code(REPLICA, "export function reconcileCommit(", "const nextBaseText"),
      draw: [
        {
          rows: [
            { name: "Both started at", parts: [{ id: "a", text: BASE, tone: "plain" }] },
            {
              name: "You",
              parts: cellsOf(firstChange.yours, BASE, "you", "y"),
            },
            {
              name: "The agent",
              parts: cellsOf(firstChange.others, BASE, "agent", "g"),
            },
          ],
        },
      ],
      values: arrives,
    },
    {
      id: "wrong",
      part: "The problem",
      title: "Doing your change as you wrote it would ruin the text",
      words: `Your change says: *replace letters 4 to 7*. That was the word “cat” in the old text. But the agent’s “A” is two letters shorter than “the”, so letters 4 to 7 are now something else.\n\nThis row is what you would get. The app never does it: your change has to be **moved** first, so that it means the same thing in the new text.`,
      code: code(
        REPLICA,
        "let incoming = commit.changeSet;",
        "nextDisplay = nextDisplay.apply(mappedInFlight);",
        "const mappedInFlight",
      ),
      draw: [
        {
          rows: [
            row("After the agent", agentText),
            {
              name: "Letters 4 to 7",
              parts: [
                { id: "a", text: agentText.slice(0, 4), tone: "faint" },
                { id: "b", text: agentText.slice(4, 7), tone: "lit" },
                { id: "c", text: agentText.slice(7), tone: "faint" },
              ],
            },
            row("Ruined", wrong, "gone"),
          ],
        },
      ],
    },
    {
      id: "lists",
      part: "Moving your change",
      title: "A change is a list that covers the whole text",
      words: `Each change is written as a row of parts from the first letter to the last: *leave this alone*, *take this away*, *add this*. Now both can be read side by side, from left to right, like two people reading the same line with a finger each.\n\nThe third row is what comes out: your change, as it should be in the text that has the agent’s change in it.`,
      code: code(OPERATIONS, MAP, "const otherCursor"),
      draw: [
        {
          rows: [
            { name: "Your change", parts: cellsOf(firstChange.yours, BASE, "you", "t") },
            { name: "The agent’s", parts: cellsOf(firstChange.others, BASE, "agent", "o") },
          ],
        },
      ],
      values: { targetOperations: firstChange.yours, otherOperations: firstChange.others },
    },
    ...stepsOf(
      first,
      "yours",
      "Moving your change",
      { target: "Your change", other: "The agent’s", built: "Yours, moved" },
      { target: "you", other: "agent" },
      agentText,
      false,
    ),
    {
      id: "same-the-other-way",
      part: "Moving the agent’s",
      title: "The agent’s change is moved past yours the same way",
      words: `The shared text now needs your moved change. But your **screen** already has your letters and lacks the agent’s. So the agent’s change is moved past yours too, and only that small change is made on your screen. Nothing you wrote is taken away and put back, so the cursor stays where it was.\n\nThe one difference is the last argument, ${link("`1` or `-1`", REPLICA, "const mappedInFlight", "incoming = incoming.map(nextInFlight")}: if both add text at the very same place, it decides whose comes first, so that everyone ends up with the same order.\n\nTurn on *Every step* to go through it letter by letter.`,
      code: code(
        REPLICA,
        "const mappedInFlight",
        "nextDisplay = nextDisplay.apply(mappedInFlight);",
        "incoming = incoming.map(nextInFlight",
      ),
      draw: [
        {
          rows: [
            { name: "On your screen", parts: [{ id: "all", text: yourText, tone: "plain" }] },
            {
              name: "The agent’s, moved",
              parts: cellsOf(second.at(-1)!.after, yourText, "agent", "b"),
            },
          ],
        },
      ],
      values: moved,
    },
    ...stepsOf(
      second,
      "agents",
      "Moving the agent’s",
      { target: "The agent’s", other: "Your change", built: "Agent’s, moved" },
      { target: "agent", other: "you" },
      yourText,
      true,
    ),
    {
      id: "same",
      part: "The same text",
      title: `Both ways end at “${String(merged["nextDisplay"])}”`,
      words: `The shared text does the agent’s change and then yours, moved. Your screen does your change and then the agent’s, moved. **Two different roads, one text.** That is the promise the whole editor stands on, and why you and several agents can write in the same file without locks or waiting for each other.\n\nThe tests check it with a hundred random runs at a time, where you, an agent and the disk all write, rather than with a few chosen examples.`,
      code: code(REPLICA, lineWith(REPLICA, "displayChange: incoming,") - 10, 11),
      draw: [
        {
          rows: [
            row("After the agent", agentText),
            {
              name: "then yours",
              parts: cellsOf(first.at(-1)!.after, agentText, "you", "b"),
            },
            row("Your screen", yourText),
            {
              name: "then the agent’s",
              parts: cellsOf(second.at(-1)!.after, yourText, "agent", "c"),
            },
            row("Both", String(merged["nextDisplay"]), "lit"),
          ],
        },
      ],
      values: merged,
    },
  ],
});
if (applied(first.at(-1)!.after, agentText) !== merged["nextDisplay"]) {
  throw new Error("The drawing does not match what the program did.");
}
