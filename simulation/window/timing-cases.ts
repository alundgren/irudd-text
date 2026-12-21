import type { WindowStep } from "./steps.ts";

export interface WindowTimingCase {
  readonly name: string;
  readonly steps: readonly WindowStep[];
}

export const WINDOW_TIMING_CASES: readonly WindowTimingCase[] = [
  {
    name: "keeps text typed while the next buffer is still loading",
    steps: [
      { kind: "humanMenu", clockAdvanceMs: 1500, menu: "new" },
      { kind: "settleEverything", clockAdvanceMs: 200 },
      { kind: "agentOpen", clockAdvanceMs: 1500, file: 0, line: 1 },
      { kind: "deliverNamed", clockAdvanceMs: 0, label: "agent calls openFile" },
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "event buffer_opened" },
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "event active_buffer_changed" },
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
    name: "does not let a late reply to a conflict choice overwrite newer saved and conflict flags",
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
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "renderer calls applyRawChanges" },
      { kind: "deliverNamed", clockAdvanceMs: 1500, label: "event buffer_committed" },
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "watcher notices file-0.txt" },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 1500,
        label: "disk read 4 of file-0.txt takes its copy",
      },
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "reply to renderer for applyRawChanges" },
      { kind: "deliverNamed", clockAdvanceMs: 1500, label: "disk read 4 of file-0.txt returns" },
      { kind: "agentOpen", clockAdvanceMs: 0, file: 1, line: 4 },
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "event disk_conflict" },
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
      { kind: "deliverNamed", clockAdvanceMs: 0, label: "watcher notices file-0.txt" },
      {
        kind: "humanType",
        clockAdvanceMs: 0,
        positionFraction: 0.3937886352650821,
        newline: false,
      },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 1500,
        label: "disk read 3 of file-0.txt takes its copy",
      },
      { kind: "externalWrite", clockAdvanceMs: 0, file: 0, content: "one\ntwo\nthree\n" },
    ],
  },
  {
    name: "notices a file change made while the file was still being opened",
    steps: [
      { kind: "agentOpen", clockAdvanceMs: 200, file: 1, line: 4 },
      { kind: "deliverNamed", clockAdvanceMs: 1500, label: "agent calls openFile" },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 0,
        label: "disk read 3 of file-1.txt takes its copy",
      },
      { kind: "externalWrite", clockAdvanceMs: 0, file: 1, content: "one\r\ntwo\r\n" },
      { kind: "deliverNamed", clockAdvanceMs: 0, label: "watcher notices file-1.txt" },
    ],
  },
  {
    name: "does not let an older read of a file win over a newer one",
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
      {
        kind: "deliverNamed",
        clockAdvanceMs: 0,
        label: "agent calls getBufferSnapshot",
        onlyIfReady: true,
      },
      { kind: "externalWrite", clockAdvanceMs: 200, file: 0, content: "" },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 200,
        label: "watcher notices file-0.txt",
        onlyIfReady: true,
      },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 0,
        label: "renderer calls applyRawChanges",
        onlyIfReady: true,
      },
      {
        kind: "agentEdit",
        clockAdvanceMs: 200,
        file: 1,
        positionFraction: 0.8910671444609761,
        asLineMatch: true,
      },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 0,
        label: "disk read 3 of file-0.txt takes its copy",
        onlyIfReady: true,
      },
      { kind: "externalWrite", clockAdvanceMs: 1500, file: 0, content: "alpha\nbeta\n" },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 0,
        label: "watcher notices file-0.txt",
        onlyIfReady: true,
      },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 0,
        label: "disk read 4 of file-0.txt takes its copy",
        onlyIfReady: true,
      },
      { kind: "externalWrite", clockAdvanceMs: 200, file: 0, content: "one\ntwo\nthree\n" },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 0,
        label: "disk read 3 of file-0.txt returns",
        onlyIfReady: true,
      },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 0,
        label: "watcher notices file-0.txt",
        onlyIfReady: true,
      },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 200,
        label: "disk read 5 of file-0.txt takes its copy",
        onlyIfReady: true,
      },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 200,
        label: "disk read 5 of file-0.txt returns",
        onlyIfReady: true,
      },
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
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "renderer calls applyRawChanges" },
      { kind: "agentOpen", clockAdvanceMs: 1500, file: 1, line: 2 },
      { kind: "deliverNamed", clockAdvanceMs: 0, label: "agent calls openFile" },
      { kind: "deliverNamed", clockAdvanceMs: 1500, label: "event buffer_committed" },
      { kind: "deliverNamed", clockAdvanceMs: 1500, label: "renderer calls updateSelection" },
      { kind: "humanMenu", clockAdvanceMs: 0, menu: "new" },
      {
        kind: "deliverNamed",
        clockAdvanceMs: 1500,
        label: "disk read 3 of file-1.txt takes its copy",
      },
      { kind: "deliverNamed", clockAdvanceMs: 1500, label: "renderer calls createUntitled" },
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "disk read 3 of file-1.txt returns" },
      { kind: "deliverNamed", clockAdvanceMs: 0, label: "event buffer_opened" },
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "reply to agent for openFile" },
      { kind: "deliverNamed", clockAdvanceMs: 200, label: "event active_buffer_changed" },
      {
        kind: "agentEdit",
        clockAdvanceMs: 0,
        file: 1,
        positionFraction: 0.9312467242125422,
        asLineMatch: true,
      },
      { kind: "deliverNamed", clockAdvanceMs: 0, label: "event buffer_opened" },
      { kind: "deliverNamed", clockAdvanceMs: 1500, label: "event active_buffer_changed" },
    ],
  },
  {
    name: "keeps text typed after undo is pressed while earlier typing is still unconfirmed",
    steps: [
      { kind: "humanType", clockAdvanceMs: 0, positionFraction: 0, newline: false },
      { kind: "humanMenu", clockAdvanceMs: 0, menu: "undo" },
      { kind: "humanType", clockAdvanceMs: 0, positionFraction: 0, newline: false },
    ],
  },
];
