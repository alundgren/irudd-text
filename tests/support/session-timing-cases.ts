import type { SessionFuzzAction } from "./session-fuzz-actions.ts";

export interface SessionTimingCase {
  readonly name: string;
  readonly steps: readonly SessionFuzzAction[];
}

export const SESSION_TIMING_CASES: readonly SessionTimingCase[] = [
  {
    name: "keeps text typed while the next buffer is still loading",
    steps: [
      { kind: "humanMenu", clockAdvanceMs: 1500, menu: "new" },
      { kind: "settleEverything", clockAdvanceMs: 200 },
      { kind: "agentOpen", clockAdvanceMs: 1500, file: 0, line: 1 },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.9715300160460174 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.38561990670859814 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.46454723458737135 },
      {
        kind: "humanType",
        clockAdvanceMs: 0,
        positionFraction: 0.15735963615588844,
        newline: false,
      },
      {
        kind: "humanType",
        clockAdvanceMs: 200,
        positionFraction: 0.7440679441206157,
        newline: false,
      },
    ],
  },
  {
    name: "does not let a late keep-buffer reply hide an edit that came after it",
    steps: [
      {
        kind: "agentEdit",
        clockAdvanceMs: 0,
        file: 1,
        positionFraction: 0.8433826779946685,
        asLineMatch: true,
      },
      { kind: "settleEverything", clockAdvanceMs: 1500 },
      {
        kind: "humanType",
        clockAdvanceMs: 200,
        positionFraction: 0.3985124498140067,
        newline: false,
      },
      { kind: "externalWrite", clockAdvanceMs: 1500, file: 0, content: "" },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.2791697133798152 },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.34757169452495873 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.8687080461531878 },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.7696279638912529 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.6431973229628056 },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.6410457754973322 },
      { kind: "agentOpen", clockAdvanceMs: 0, file: 1, line: 4 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.4699337659403682 },
      { kind: "humanResolveConflict", clockAdvanceMs: 200, resolution: "reload_disk" },
    ],
  },
  {
    name: "clears the conflict banner when the reloaded file text arrives",
    steps: [
      { kind: "agentOpen", clockAdvanceMs: 0, file: 1, line: 3 },
      { kind: "settleEverything", clockAdvanceMs: 200 },
      { kind: "externalWrite", clockAdvanceMs: 0, file: 1, content: "" },
      {
        kind: "humanType",
        clockAdvanceMs: 1500,
        positionFraction: 0.864647377980873,
        newline: false,
      },
      { kind: "settleEverything", clockAdvanceMs: 1500 },
      { kind: "humanResolveConflict", clockAdvanceMs: 0, resolution: "reload_disk" },
    ],
  },
  {
    name: "clears the conflict banner when the file goes back to the saved text",
    steps: [
      { kind: "externalWrite", clockAdvanceMs: 200, file: 0, content: "one\r\ntwo\r\n" },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.6886253571137786 },
      {
        kind: "humanType",
        clockAdvanceMs: 0,
        positionFraction: 0.3937886352650821,
        newline: false,
      },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.5408589246217161 },
      { kind: "externalWrite", clockAdvanceMs: 0, file: 0, content: "one\ntwo\nthree\n" },
    ],
  },
  {
    name: "notices a file change made while the file was still being opened",
    steps: [
      { kind: "agentOpen", clockAdvanceMs: 200, file: 1, line: 4 },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.7019149917177856 },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.6042141772340983 },
      { kind: "externalWrite", clockAdvanceMs: 0, file: 1, content: "one\r\ntwo\r\n" },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.2989745249506086 },
    ],
  },
  {
    name: "does not let a disk sync act on an old read of the file during a save",
    steps: [
      {
        kind: "agentEdit",
        clockAdvanceMs: 200,
        file: 0,
        positionFraction: 0.13706274470314384,
        asLineMatch: true,
      },
      {
        kind: "humanType",
        clockAdvanceMs: 200,
        positionFraction: 0.9690548868384212,
        newline: false,
      },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.5506372479721904 },
      { kind: "externalWrite", clockAdvanceMs: 200, file: 0, content: "" },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.8695494800340384 },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.022288350388407707 },
      {
        kind: "agentEdit",
        clockAdvanceMs: 200,
        file: 1,
        positionFraction: 0.8910671444609761,
        asLineMatch: true,
      },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.9745515896938741 },
      { kind: "externalWrite", clockAdvanceMs: 1500, file: 0, content: "alpha\nbeta\n" },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.8268139318097383 },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.9182380174752325 },
      { kind: "externalWrite", clockAdvanceMs: 200, file: 0, content: "one\ntwo\nthree\n" },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.7740781286265701 },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.7466362393461168 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.9970201675314456 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.9394173545297235 },
    ],
  },
  {
    name: "ends on the buffer opened last when a switch away from it was still loading",
    steps: [
      { kind: "humanMenu", clockAdvanceMs: 200, menu: "new" },
      { kind: "agentOpen", clockAdvanceMs: 0, file: 0, line: 4 },
    ],
  },
  {
    name: "ends on the buffer opened last when New and an agent open cross each other",
    steps: [
      {
        kind: "humanType",
        clockAdvanceMs: 200,
        positionFraction: 0.09709080983884633,
        newline: false,
      },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.1340658008120954 },
      { kind: "agentOpen", clockAdvanceMs: 1500, file: 1, line: 2 },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.716533413855359 },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.3442486338317394 },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.06841853866353631 },
      { kind: "humanMenu", clockAdvanceMs: 0, menu: "new" },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.868486515013501 },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.06877590133808553 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.7460553296841681 },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.5208037693519145 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.765883072046563 },
      { kind: "deliver", clockAdvanceMs: 200, laneFraction: 0.9676004543434829 },
      {
        kind: "agentEdit",
        clockAdvanceMs: 0,
        file: 1,
        positionFraction: 0.9312467242125422,
        asLineMatch: true,
      },
      { kind: "deliver", clockAdvanceMs: 0, laneFraction: 0.5717734990175813 },
      { kind: "deliver", clockAdvanceMs: 1500, laneFraction: 0.6337615507654846 },
    ],
  },
];
