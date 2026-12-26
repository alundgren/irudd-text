import { describe, expect, it } from "vite-plus/test";
import type { AgentPresence, KnownAgent, Question } from "@irudd-text/authority";
import {
  askAgainTargetOf,
  nameOfAgent,
  receiverOf,
  workingNoticeOf,
} from "../apps/desktop/src/renderer/glass/agent-status.ts";

const RESIDENT: KnownAgent = {
  agentId: "t3:1",
  name: "Helper",
  chatTitle: "Fix room",
  folderName: "irudd-text",
  takesMarks: true,
  place: "resident",
};
const OTHER_RESIDENT: KnownAgent = {
  agentId: "t3:2",
  name: "Codex",
  chatTitle: "Refactor",
  folderName: "irudd-text",
  takesMarks: true,
  place: "resident",
};
const VISITOR: KnownAgent = {
  agentId: "t3:3",
  name: "Antigravity",
  chatTitle: "Popup",
  folderName: "t3code",
  takesMarks: true,
  place: "visitor",
};
const ELSEWHERE: KnownAgent = {
  agentId: "t3:4",
  name: "Far",
  chatTitle: "Other repo",
  folderName: "other",
  takesMarks: true,
  place: "elsewhere",
};
const TERMINAL: KnownAgent = {
  agentId: "agent:1",
  name: "Terminal",
  folderName: "irudd-text",
  takesMarks: false,
  place: "resident",
};

function presenceOf(...agents: AgentPresence["agents"]): AgentPresence {
  return {
    canSendMarks: agents.some((agent) => agent.place !== "elsewhere" && agent.takesMarks),
    agents,
  };
}

function questionThat(
  status: Question["status"],
  options: {
    readonly agentId?: string;
    readonly agentName?: string;
    readonly folderId?: string | null;
  } = {},
): Question {
  return {
    questionId: "q",
    agentId: options.agentId ?? RESIDENT.agentId,
    folderId: options.folderId === undefined ? "f" : options.folderId,
    askedAtMs: 0,
    message: "",
    marks: [],
    picturePaths: [],
    answers: [],
    status,
    ...(options.agentName === undefined ? {} : { agentName: options.agentName }),
  };
}

describe("agent room selection and working notices", () => {
  it("picks the lone room receiver, ignores elsewhere, and never guesses between two", () => {
    expect(receiverOf([TERMINAL, ELSEWHERE, RESIDENT], undefined)).toEqual(RESIDENT);
    expect(receiverOf([TERMINAL, ELSEWHERE], undefined)).toBeUndefined();
    expect(receiverOf([RESIDENT, OTHER_RESIDENT], undefined)).toBeUndefined();
    expect(receiverOf([RESIDENT, OTHER_RESIDENT], OTHER_RESIDENT.agentId)).toEqual(OTHER_RESIDENT);
  });

  it("does not silently fall back when a picked agent leaves", () => {
    expect(receiverOf([OTHER_RESIDENT], RESIDENT.agentId)).toBeUndefined();
  });

  it("names a different receiver for Ask again when the original is gone", () => {
    expect(askAgainTargetOf([RESIDENT, OTHER_RESIDENT], RESIDENT.agentId)).toEqual({
      agent: RESIDENT,
      isDifferent: false,
    });
    expect(askAgainTargetOf([OTHER_RESIDENT], RESIDENT.agentId)).toEqual({
      agent: OTHER_RESIDENT,
      isDifferent: true,
    });
    expect(askAgainTargetOf([OTHER_RESIDENT, VISITOR], RESIDENT.agentId)).toBeUndefined();
  });

  it("shows the folder name for visitors", () => {
    expect(nameOfAgent(RESIDENT)).toBe("Helper: Fix room");
    expect(nameOfAgent(VISITOR)).toBe("Antigravity: Popup (t3code)");
  });

  it("scopes working notices to the current folder and reachable room agents", () => {
    const presence = presenceOf(RESIDENT, ELSEWHERE);

    expect(workingNoticeOf(presence, [questionThat("waiting")], "f")?.words).toBe("Sent to Helper");
    expect(
      workingNoticeOf(presence, [questionThat("looking", { agentName: "Helper" })], "f")?.words,
    ).toBe("Helper is looking");
    expect(
      workingNoticeOf(presence, [questionThat("looking", { agentName: "Helper" })], "other-folder"),
    ).toBeUndefined();
    expect(workingNoticeOf(presenceOf(TERMINAL), [questionThat("waiting")], "f")).toBeUndefined();
  });
});
