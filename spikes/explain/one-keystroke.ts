import { recordRun, type RecordedStep, type Stop } from "./record-run.ts";
import { callsOf, code, lineWith, link, recorded, ROOT, writeWalk } from "./walk-file.ts";

const SCRIPT = "spikes/explain/runs/one-keystroke.ts";
const CONTROLLER = "packages/editor-view/src/editor-controller.ts";
const CONTEXT = "packages/editor-view/src/surface/edit-context.ts";
const OPEN_FILE = "apps/desktop/src/renderer/session/open-file.ts";
const CLIENT = "packages/authority/src/ipc/rpc-client.ts";
const SERVER = "packages/authority/src/ipc/rpc-server.ts";
const SERVICE = "packages/authority/src/authority/authority-service.ts";
const FILE_OPS = "packages/authority/src/authority/buffer-file-ops.ts";
const RECOVERY = "packages/authority/src/persistence/recovery-store.ts";
const REPLICA = "packages/core/src/sync/optimistic-replica.ts";

const replica = {
  onScreen: "this.replica.displayText.toString()",
  baseText: "this.replica.baseText.toString()",
  baseRev: "this.replica.baseRev",
  inFlight: "this.replica.inFlight ? this.replica.inFlight.changeSet.toChanges() : null",
  pending: "this.replica.pending.map((item) => item.changeSet?.toChanges() ?? item.kind)",
};

const stops: readonly Stop[] = [
  {
    name: "typed",
    file: CONTROLLER,
    at: "const applied = applyLocalReplicaEdit(this.replica, {",
    watch: { insert: "insert", clampedFrom: "clampedFrom", ...replica },
  },
  { name: "drawn", file: CONTROLLER, at: "this.onTextChange(applied.changeSet);", watch: replica },
  {
    name: "sent",
    file: CONTROLLER,
    at: "this.onSendEdit(taken.outbound);",
    watch: { "taken.outbound": "taken.outbound", ...replica },
  },
  {
    name: "wire",
    file: CLIENT,
    at: 'JSON.stringify({ kind: "request", id, method, params })',
    when: 'method === "applyRawChanges"',
    watch: { method: "method", params: "params" },
  },
  {
    name: "arrived",
    file: SERVER,
    at: "return call.run(authority",
    when: 'method === "applyRawChanges"',
    watch: { method: "method", actorId: "actorId", params: "params" },
  },
  {
    name: "applied",
    file: SERVICE,
    at: "const mutated = applyRawChangesToState(state, options);",
    watch: {
      "state.text": "state.text.toString()",
      "state.rev": "state.rev",
      "options.baseRev": "options.baseRev",
      "options.changes": "options.changes",
    },
  },
  {
    name: "kept",
    file: FILE_OPS,
    at: "store.appendRecoveryEdit(state.uri, commit.rev, commit.changes)",
    watch: { "state.text": "state.text.toString()", "commit.rev": "commit.rev" },
  },
  {
    name: "whole",
    file: FILE_OPS,
    at: "persistDocumentRecovery(store, state);",
    after: "export function persistCommitForRecovery(",
    watch: { "state.text": "state.text.toString()", "commit.rev": "commit.rev" },
  },
  {
    name: "written",
    file: RECOVERY,
    at: ".run({ uri, rev, changes: JSON.stringify(changes) });",
    watch: { rev: "rev", changes: "changes" },
  },
  {
    name: "told",
    file: SERVICE,
    at: "listener(event);",
    when: 'event.kind === "buffer_committed"',
    watch: {
      "event.kind": "event.kind",
      "event.rev": "event.rev",
      "event.clientEditId": "event.clientEditId",
      "event.dirty": "event.dirty",
      listeners: "this.subscribers.size",
    },
  },
  {
    name: "heard",
    file: OPEN_FILE,
    at: "this.surface.receiveCommit({",
    watch: {
      "event.rev": "event.rev",
      "event.clientEditId": "event.clientEditId",
      isNews: "isNews",
      onScreen: "this.controller.text.toString()",
    },
  },
  {
    name: "confirmed",
    file: REPLICA,
    at: "const nextDisplay = applyPendingEdits(nextBaseText, replica.pending);",
    watch: {
      nextBaseText: "nextBaseText.toString()",
      "commit.rev": "commit.rev",
      onScreen: "replica.displayText.toString()",
      pending: "replica.pending.map((item) => item.changeSet.toChanges())",
    },
  },
];

const run = await recordRun({ script: SCRIPT, root: ROOT, stops });
if (run.neverReached.length > 0) {
  throw new Error(`Never reached: ${run.neverReached.join(", ")}`);
}
if (process.argv.includes("--list")) {
  for (const { stop, line, values } of run.steps) {
    process.stdout.write(`${stop} ${line} ${JSON.stringify(values).slice(0, 260)}\n`);
  }
}

const taken = new Map<string, number>();
const next = (name: string): RecordedStep => {
  const already = taken.get(name) ?? 0;
  taken.set(name, already + 1);
  const found = run.steps.filter(({ stop }) => stop === name)[already];
  if (!found) {
    throw new Error(`"${name}" was not reached ${already + 1} times.`);
  }
  return found;
};

const lanes = [
  { id: "you", name: "You", sub: "keyboard and screen" },
  { id: "window", name: "The window", sub: "your own copy" },
  { id: "authority", name: "The authority", sub: "the shared text" },
  { id: "disk", name: "Safe copy", sub: "on disk" },
];
const messages: { from: string; to: string; text: string; tone?: string }[] = [];
const say = (from: string, to: string, text: string, tone?: string) => {
  messages.push({ from, to, text, ...(tone ? { tone } : {}) });
  return [{ lanes, messages: messages.map((message) => ({ ...message })) }];
};

const at = (step: RecordedStep, from: number, to: number) =>
  code(step.file, step.line - from, from + to, step.line);

const steps: object[] = [];
const add = (id: string, part: string, title: string, words: string, more: object): void => {
  steps.push({ id, part, title, words, ...more });
};

add(
  "key",
  "On your side",
  "You press h",
  `Chromium does not put the letter in the page itself. It asks the editor what to do with it, which is how things like ’´’ followed by ’e’, or Japanese input, come out right. The editor turns “letter 5 in this little piece of text” into a place in the whole file.\n\n*This one step happens in a real browser window, so it is not part of the recording. Everything after it was recorded.*`,
  {
    code: code(
      CONTEXT,
      "const onTextUpdate = (rawEvent",
      32,
      "const applied = this.controller.applyLocalReplace(",
    ),
    draw: say("you", "window", "h"),
  },
);
let step = next("typed");
add(
  "own-copy",
  "On your side",
  "The window writes it in its own copy",
  `The window has its own copy of the text, called a *replica*. The letter goes in there at once. No one is asked, nothing is waited for.\n\nTwo texts are kept: \`baseText\` is what the authority is known to have, and \`onScreen\` is that plus everything you have typed since.`,
  {
    code: at(step, 14, 8),
    draw: say("window", "window", "put h in my copy"),
    values: step.values,
    calls: callsOf(step),
  },
);
step = next("drawn");
add(
  "on-screen",
  "On your side",
  "You see the letter",
  `It is drawn now, before anyone else has heard of it. This is why the editor never feels slow, even if the authority is busy with a large file or a slow disk.\n\nThe new letter waits in \`pending\`: typed, but not yet told.`,
  { code: at(step, 5, 4), draw: say("window", "you", "say h"), values: step.values },
);
step = next("sent");
add(
  "send",
  "On your side",
  "It is sent to the authority",
  `The change moves from \`pending\` to \`inFlight\`. It carries the number of the text it was made on, \`baseRev\`, so the authority can tell whether someone else got in first.\n\n**Only one change is on its way at a time.** That keeps the sums simple when others are writing too.`,
  {
    code: at(step, 12, 2),
    draw: say("window", "authority", "add h, on text 0"),
    values: step.values,
    calls: callsOf(step),
  },
);
step = next("typed");
const second = next("drawn");
add(
  "second-letter",
  "On your side",
  "You press i before any answer has come",
  `The first letter is still on its way, so the second waits in \`pending\`. It is on your screen all the same. Type a whole word while the authority is busy and it all gathers here, as one change.\n\nWatch \`pending\` and \`inFlight\` to see them hand over.`,
  {
    code: code(
      CONTROLLER,
      lineWith(CONTROLLER, "private flushOutbound(): void {"),
      8,
      lineWith(
        CONTROLLER,
        "this.replica.inFlight !== undefined",
        lineWith(CONTROLLER, "private flushOutbound(): void {"),
      ),
    ),
    draw: say("window", "you", "say hi"),
    values: second.values,
  },
);
step = next("wire");
add(
  "wire",
  "To the authority",
  "Out through a pipe, as one line of text",
  `The authority is another program. It is reached through a pipe that only programs on this computer can open, never through the network.\n\nIn the app the window cannot open the pipe itself. The main process does it, and only for the calls on ${link("this list", "apps/desktop/src/ipc.contract.ts", "FORWARDED_AUTHORITY_METHODS", 8)}.`,
  {
    code: at(step, 4, 2),
    draw: say("window", "window", "write one line to the pipe"),
    values: step.values,
  },
);
step = next("arrived");
add(
  "arrived",
  "To the authority",
  "The authority checks it before using it",
  `\`decodePayload\` checks the shape of what came in. Nothing that arrives from outside is believed.\n\nLook at \`actorId\`: it is \`human\`. An agent’s change comes in through **exactly this door**, with \`agent:…\` instead. That is how an agent can do what you can, and why each has an undo of their own.`,
  {
    code: at(step, 11, 1),
    draw: say("authority", "authority", "is this well formed? who is it?"),
    values: step.values,
  },
);
step = next("applied");
add(
  "shared",
  "To the authority",
  "The letter goes into the shared text",
  `This is the text that counts. \`options.baseRev\` is the same as \`state.rev\`, so nobody got in between and the change fits as it is.\n\nHad an agent written something in that moment, the change would first have been moved. That is another walk: *When you and an agent type at the same moment*.`,
  {
    code: at(step, 10, 5),
    draw: say("authority", "authority", "text 1 is “say h”"),
    values: step.values,
    calls: callsOf(step),
  },
);
step = next("whole");
add(
  "safe",
  "To the authority",
  "It is written down in case of a crash",
  `Before anyone is told, the text is put in a small database. If the power goes now, the letter is still there when you start again, although you never saved.\n\nThis is the first change since the file was opened, so the database has nothing to add to yet, and the whole text goes in. For the next letter only the change is written, so typing in a large file stays cheap. Turn on *Every step* and look for [that moment](#step-i-written).`,
  {
    code: at(step, 12, 1),
    draw: say("authority", "disk", "text 1: say h"),
    values: step.values,
    calls: callsOf(step),
  },
);
step = next("told");
add(
  "told",
  "Back again",
  "Everyone is told",
  `Not only the window that typed: anyone who listens hears that the text is now number 1. The event also says whether the file has unsaved text, so the window never has to work that out for itself.`,
  {
    code: at(step, 2, 2),
    draw: say("authority", "window", "text 1: h was added"),
    values: step.values,
    calls: callsOf(step),
  },
);
step = next("heard");
const confirmed = next("confirmed");
add(
  "own-letter",
  "Back again",
  "The window knows its own letter",
  `\`clientEditId\` is the mark the window put on the change when it sent it. So the letter is not put in a second time. The window only learns: *your h is in*. The text on the screen stays as it was, and so does the cursor.\n\n\`isNews\` is true here, and still nothing is added: it only says that the number is newer than the one the window had.\n\n\`baseText\` catches up with the authority. The \`i\` is still only yours.`,
  {
    code: at(confirmed, 6, 12),
    draw: say("window", "window", "that one is mine, done"),
    values: { ...step.values, ...confirmed.values },
    calls: callsOf(confirmed),
  },
);
step = next("sent");
add(
  "next-one",
  "Back again",
  "Now the i may go",
  `The way is free, so what waited in \`pending\` is sent, on top of text 1. The same round again.`,
  {
    code: at(step, 12, 2),
    draw: say("window", "authority", "add i, on text 1"),
    values: step.values,
  },
);
const rest: readonly [string, string, string, string, string][] = [
  ["wire", "Through the pipe again", "window", "window", "write one line to the pipe"],
  ["arrived", "Checked again", "authority", "authority", "well formed, and from you"],
  ["applied", "Into the shared text", "authority", "authority", "text 2 is “say hi”"],
  ["written", "Only the change is written now", "authority", "disk", "text 2: add i"],
  ["told", "Everyone is told", "authority", "window", "text 2: i was added"],
];
for (const [name, title, from, to, text] of rest) {
  step = next(name);
  add(
    `i-${name}`,
    "Back again",
    title,
    name === "written"
      ? "The database already has text 1, so the letter is enough."
      : "The same as for the h.",
    {
      small: true,
      code: at(step, 4, 2),
      draw: say(from, to, text),
      values: step.values,
    },
  );
}
step = next("confirmed");
add(
  "agree",
  "Back again",
  "Both have the same text",
  `Nothing is in flight and nothing is pending. Your copy and the shared text are the same again.\n\nIt took two rounds and you noticed none of them: the letters were on the screen from the first step. **Your screen is always ahead, and the authority is always right.**`,
  { code: at(step, 6, 12), draw: say("window", "window", "same text again"), values: step.values },
);

writeWalk("one-keystroke", {
  title: "What happens when you press a key",
  recorded: recorded(SCRIPT),
  steps,
});
