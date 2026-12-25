import { execFileSync } from "node:child_process";
import { recordRun, type Recording, type Stop } from "./record-run.ts";
import { codeAsItWas, fileAt, linesBetween } from "./old-code.ts";
import { code, lineWith, link, recorded, ROOT, writeWalk, notIn } from "./walk-file.ts";

const SCRIPT = "spikes/explain/runs/undo-then-type.ts";
const FIX = "0250da2";
const CONTROLLER = "packages/editor-view/src/editor-controller.ts";
const REPLICA = "packages/core/src/sync/optimistic-replica.ts";
const SERVICE = "packages/authority/src/authority/authority-service.ts";
const OPEN_FILE = "apps/desktop/src/renderer/session/open-file.ts";
const OLD_SESSION = "apps/desktop/src/renderer/desktop-session.ts";
const MODEL = "simulation/window/model.ts";
const CASES = "simulation/window/timing-cases.ts";
const WORLD = "simulation/window/world.ts";

const queue = {
  onScreen: "this.replica.displayText.toString()",
  inFlight: "this.replica.inFlight ? this.replica.inFlight.changeSet.toChanges() : null",
  pending:
    "this.replica.pending.map((item) => item.kind === 'edit' ? item.changeSet.toChanges() : item.kind)",
};
const shared = (watch: Readonly<Record<string, string>>): readonly Stop[] => [
  {
    name: "typed",
    file: CONTROLLER,
    at: "applyLocalReplicaEdit(this.replica, {",
    watch: { insert: "insert", ...watch },
  },
  {
    name: "sent",
    file: CONTROLLER,
    at: "this.onSendEdit(taken.outbound);",
    watch: { sent: "taken.outbound.changes", ...watch },
  },
  {
    name: "applied",
    file: SERVICE,
    at: "if (mutated.nextState && mutated.commit) {",
    after: "applyRawChangesToState(state, options)",
    watch: { sharedText: "mutated.nextState.text.toString()" },
  },
  {
    name: "undone",
    file: SERVICE,
    at: "if (mutated.nextState && mutated.commit) {",
    after: 'applyUndoRedoToState(state, actorId, "undo")',
    watch: { textBefore: "state.text.toString()", sharedText: "mutated.nextState.text.toString()" },
  },
];

const old = codeAsItWas(`${FIX}~1`);
const [before, after] = await Promise.all([
  recordRun({
    script: `${ROOT}/${SCRIPT}`,
    args: [old],
    root: old,
    stops: [
      ...shared({
        onScreen: queue.onScreen,
        buffered: "this.replica.buffered ? this.replica.buffered.toChanges() : null",
      }),
      {
        name: "undo pressed",
        file: OLD_SESSION,
        at: "await this.currentController.whenSettled();",
        after: "private async runHistoryAction(",
        watch: { hasPendingEdits: "this.currentController.hasPendingEdits" },
      },
    ],
  }),
  recordRun({
    script: SCRIPT,
    args: [ROOT],
    root: ROOT,
    stops: [
      ...shared(queue),
      {
        name: "undo pressed",
        file: CONTROLLER,
        at: "if (!this.composing) {",
        after: "this.replica = queueReplicaBarrier(this.replica, id);",
        watch: queue,
      },
      {
        name: "waits behind",
        file: CONTROLLER,
        at: "this.onTextChange(applied.changeSet);",
        watch: { insert: "insert", ...queue },
      },
      {
        name: "undo starts",
        file: CONTROLLER,
        at: "this.startInFlightAction(entry);",
        watch: queue,
      },
    ],
  }),
]);
for (const run of [before, after]) {
  if (run.neverReached.length > 0) {
    throw new Error(`Never reached: ${run.neverReached.join(", ")}`);
  }
}

const lanes = [
  { id: "you", name: "You" },
  { id: "window", name: "The window" },
  { id: "authority", name: "The authority" },
];

const textOf = (value: unknown): string => (value as { insert: string }[])[0]?.insert ?? "";
const linesOf = (run: Recording) =>
  run.steps
    .filter(({ stop }) => stop !== "waits behind")
    .map(({ stop, values }) => {
      switch (stop) {
        case "typed":
          return { from: "you", to: "window", text: `type ${values["insert"]}` };
        case "undo pressed":
          return { from: "you", to: "window", text: "press undo" };
        case "sent":
          return { from: "window", to: "authority", text: `add ${textOf(values["sent"])}` };
        case "undo starts":
          return { from: "window", to: "authority", text: "undo" };
        case "undone":
          return { from: "authority", to: "authority", text: `undo: “${values["sharedText"]}”` };
        default:
          return { from: "authority", to: "authority", text: `“${values["sharedText"]}”` };
      }
    });
const oldMessages = linesOf(before);
const undoneAt = before.steps.findIndex(({ stop }) => stop === "undone");
oldMessages.splice(undoneAt, 0, { from: "window", to: "authority", text: "undo" });
const newMessages = linesOf(after);
const lost = newMessages.findIndex(({ text }) => text === "undo");
const run = (
  title: string,
  all: readonly object[],
  until: number,
  tones: Record<number, string> = {},
) => ({
  title,
  lanes,
  messages: all
    .slice(0, until)
    .map((message, index) => ({ ...message, ...(tones[index] ? { tone: tones[index] } : {}) })),
});

const valuesAt = (recording: Recording, stop: string, number = 0) =>
  recording.steps.filter((step) => step.stop === stop)[number]!.values;

const files = execFileSync("git", ["show", "--stat=200", "--format=", FIX], { cwd: ROOT })
  .toString()
  .trim()
  .split("\n")
  .slice(0, -1)
  .map((line) => line.split("|")[0]!.trim());

const box = (id: string, x: number, text: string, tone: string, sub?: string) => ({
  id,
  x,
  y: 66,
  w: 126,
  h: 58,
  text,
  tone,
  ...(sub ? { sub } : {}),
});
const queueDrawing = (
  parts: readonly { id: string; text: string; tone: string; sub?: string }[],
  sent: readonly { id: string; text: string; tone: string; sub?: string }[] = [],
) => ({
  width: 640,
  height: 150,
  boxes: [
    {
      id: "area",
      x: 0,
      y: 10,
      w: 440,
      h: 134,
      look: "area",
      text: "Waiting, first in line to the right",
    },
    { id: "way", x: 462, y: 10, w: 178, h: 134, look: "area", text: "On its way", tone: "lit" },
    ...parts.map((part, index) => box(part.id, 300 - index * 142, part.text, part.tone, part.sub)),
    ...sent.map((part) => box(part.id, 488, part.text, part.tone, part.sub)),
  ],
  links: [],
});
const good = { id: "good", text: "Good", tone: "you" };
const undo = { id: "undo", text: "Undo", tone: "lit", sub: "nothing passes" };
const nice = { id: "nice", text: "Nice", tone: "you" };

const flush = lineWith(CONTROLLER, "private flushOutbound(): void {");
const inFlush = (now: string) => code(CONTROLLER, flush, 28, lineWith(CONTROLLER, now, flush));

writeWalk("undo-order", {
  title: "A change explained: undo, and then typing on",
  recorded: recorded(`${SCRIPT}, on the code before ${FIX} and on the code now`),
  steps: [
    {
      id: "problem",
      part: "What was wrong",
      title: "You undo, type on, and lose what you just typed",
      words: `You write “Good”, change your mind, press undo, and type “Nice”. Three things, quickly after each other.\n\nThe result was “ morning”. **Both words were gone.** You had to be quicker than the answer from the authority, so it happened seldom and looked like bad luck. This is the kind of bug that makes you stop trusting an editor.\n\nThe steps here come from running the same three key presses on the code from before the change and on the code now.`,
      alone: true,
      draw: [
        {
          rows: [
            { name: "The file", parts: [{ id: "m", text: " morning", tone: "plain" }] },
            {
              name: "You wanted",
              parts: [
                { id: "n", text: "Nice", tone: "you" },
                { id: "m", text: " morning", tone: "plain" },
              ],
            },
            { name: "You got", parts: [{ id: "m", text: before.output, tone: "lit" }] },
          ],
        },
      ],
      values: { before: before.output, now: after.output },
    },
    {
      id: "waiting",
      part: "What was wrong",
      title: "Undo waited until everything was quiet",
      words: `Undo is done by the authority, and it must not get there before the letters it should take back. So undo waited for \`whenSettled\`: *until nothing is on its way*.\n\nIt sounds careful. But it waits for the wrong thing. It says nothing about what you type **while** it waits. Red is how it was, green is what replaced it.`,
      alone: true,
      draw: [run("Before the change", oldMessages, 3, { 2: "lit" })],
      change: {
        file: OLD_SESSION,
        before: linesBetween(
          fileAt(`${FIX}~1`, OLD_SESSION),
          "private async runHistoryAction(",
          "await this.bridge.redo(targetUri);",
        ),
        after: linesBetween(
          fileAt(FIX, OLD_SESSION),
          "private async runHistoryAction(",
          "await this.bridge.redo(targetUri);",
        ),
      },
      values: valuesAt(before, "undo pressed"),
    },
    {
      id: "overtaken",
      part: "What was wrong",
      title: "“Nice” slipped past, and was undone too",
      words: `Your new word was sent while undo stood waiting. When it was quiet at last, the authority had “GoodNice morning”.\n\nBoth words were typed in one go, so to the authority they are **one thing to undo**. It did what it was asked, and took back both.`,
      alone: true,
      draw: [
        run("Before the change", oldMessages, oldMessages.length, {
          5: "gone",
          [oldMessages.length - 1]: "gone",
        }),
      ],
      values: valuesAt(before, "undone"),
    },
    {
      id: "idea",
      part: "The idea",
      title: "Undo stands in line, among the letters",
      words: `The order you did things in is the only thing that matters, and there was already a line that keeps an order: the changes that wait to be sent. So undo is put in it as an item of its own, called a *barrier*.\n\nHow long things take no longer matters. That is why this is better than a cleverer way of waiting.`,
      code: code(
        REPLICA,
        "export function queueReplicaBarrier(",
        10,
        "const nextPending: PendingReplicaItem[] = [...replica.pending, {",
      ),
      draw: [queueDrawing([undo], [good])],
      values: valuesAt(after, "undo pressed"),
    },
    {
      id: "behind",
      part: "The idea",
      title: "What you type next ends up behind it",
      words: `Letters that wait are normally put together into one change, so a whole word goes in one trip. But only with the **last** item in line, and only if that is text.\n\nThe last item is now the barrier. So “Nice” becomes a new item behind it, and cannot be mixed up with “Good”. No line of code had to say “do not mix across an undo”.`,
      code: code(
        REPLICA,
        "const nextPending = [...replica.pending];",
        12,
        'if (last?.kind === "edit") {',
      ),
      draw: [queueDrawing([undo, nice], [good])],
      values: valuesAt(after, "waits behind", 1),
    },
    {
      id: "one-at-a-time",
      part: "The idea",
      title: "“Good” has arrived, so undo may go",
      words: `One thing is on its way at a time, whether it is text or an undo. When the answer for “Good” has come, the first in line is the barrier, and undo is sent.\n\n“Nice” is on your screen all along. It is only not told yet.`,
      code: inFlush("this.startInFlightAction(entry);"),
      draw: [queueDrawing([nice], [{ ...undo, sub: "takes back Good" }])],
      values: valuesAt(after, "undo starts"),
    },
    {
      id: "then-nice",
      part: "The idea",
      title: "Only now is “Nice” sent",
      words: `The undo took back “Good” and nothing else, because nothing else was there. Your new word goes in after it.\n\n${link("Undo and redo", OPEN_FILE, "async runHistoryAction(", 11)} stand in this line. Save still waits for quiet, and there it does no harm: at worst a few letters more are saved.`,
      code: inFlush("this.onSendEdit(taken.outbound);"),
      draw: [queueDrawing([], [nice])],
      values: valuesAt(after, "sent", 1),
    },
    {
      id: "three-places",
      part: "The idea",
      title: "The whole idea is in three places",
      words: `Undo is put last in line. What you type later cannot be merged past it. And it leaves the line only when it is first and nothing is on its way.\n\nThe rest of the change is there to carry this through.`,
      alone: true,
      pieces: [
        code(REPLICA, "const nextPending: PendingReplicaItem[] =", 0),
        code(REPLICA, 'if (last?.kind === "edit") {', 9, "nextPending.push({ kind:"),
        code(REPLICA, 'first?.kind !== "barrier"', 2, 'first?.kind !== "barrier"'),
      ],
    },
    {
      id: "side-by-side",
      part: "Before and now",
      title: "The same three key presses, before and now",
      words: `They part where the window speaks for the second time. Before, “Nice” went first and undo came last. Now undo goes first, in the order you did it.`,
      alone: true,
      draw: [
        run("Before", oldMessages, oldMessages.length, {
          5: "gone",
          [oldMessages.length - 1]: "gone",
        }),
        run("Now", newMessages, newMessages.length, {
          [lost]: "lit",
          [newMessages.length - 1]: "new",
        }),
      ],
      values: { before: before.output, now: after.output },
    },
    {
      id: "excused",
      part: "Will it stay fixed?",
      title: "The tests had been told to look away",
      words: `This is the most useful part of the change. A hundred random runs check that nothing you type is ever lost. They did **not** find this, because the model of what must be true made an exception: *after an undo, typing may be replaced*.\n\nUndo no longer gets that exception. Only reading the file again from disk does, where it is true.`,
      code: code(MODEL, "recordHistoryRequested(uri", 7),
      change: {
        file: MODEL,
        before: linesBetween(
          fileAt(`${FIX}~1`, MODEL),
          "recordHistoryOrReloadRequested(uri",
          "  }",
        ),
        after: linesBetween(
          fileAt(FIX, MODEL),
          "recordHistoryRequested(uri",
          "this.buffersWhereTypingMayBeReplaced.add(uri);",
        ).concat("\n  }"),
      },
    },
    {
      id: "case",
      part: "Will it stay fixed?",
      title: "And your three key presses are a test now",
      words: `The order is written down and played the same way each time, so this does not depend on luck: type, undo, type, with no time in between.`,
      code: code(
        CASES,
        lineWith(CASES, "keeps text typed after undo is pressed while earlier typing") - 1,
        7,
        "keeps text typed after undo is pressed while earlier typing",
      ),
    },
    (earlier: readonly object[]) => ({
      id: "not-told",
      part: "Will it stay fixed?",
      title: "What this walk did not show you",
      words: `The change touched ${files.length} files. These were not shown:\n\n${notIn(
        earlier,
        files,
      )
        .map((file) => `- \`${file}\``)
        .join(
          "\n",
        )}\n\nOne thing in the files that were shown is worth your own look: ${link("undo that is still in line is dropped", CONTROLLER, "private dropQueuedActions(): void {", 9)} when the text is fetched again from the authority. The press is then lost without a word. It is seldom, and hard to do better, but it was a decision.`,
      code: code(CONTROLLER, "private dropQueuedActions(): void {", 9),
    }),
  ],
});
