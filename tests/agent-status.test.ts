import { describe, expect, it } from "vite-plus/test";
import type { AgentPresence, Question } from "@irudd-text/authority";
import { describeAgents } from "../apps/desktop/src/renderer/glass/agent-status.ts";

const READY = { agentId: "t3:1", name: "Helper", takesMarks: true };
const CONNECTED = { agentId: "agent:1", name: "Terminal", takesMarks: false };

function presenceOf(...agents: AgentPresence["agents"]): AgentPresence {
  return { canSendMarks: agents.some((agent) => agent.takesMarks), agents };
}

function questionThat(status: Question["status"], agentName?: string): Question {
  return {
    questionId: "q",
    agentId: READY.agentId,
    folderId: "f",
    askedAtMs: 0,
    message: "",
    marks: [],
    picturePaths: [],
    answers: [],
    status,
    ...(agentName === undefined ? {} : { agentName }),
  };
}

describe("what the bar says about agents", () => {
  it("offers to connect one when there is none", () => {
    expect(describeAgents(presenceOf(), [], 0).words).toBe("Connect an agent");
  });

  it("only calls an agent ready when it can get marks", () => {
    expect(describeAgents(presenceOf(CONNECTED, READY), [], 0).words).toBe("Helper is ready");
    expect(describeAgents(presenceOf(CONNECTED), [], 0).words).toBe("Terminal is connected");
    expect(
      describeAgents(presenceOf(CONNECTED, { ...CONNECTED, agentId: "agent:2" }), [], 0).words,
    ).toBe("2 agents are connected");
  });

  it("follows a question from sent to looking to answered", () => {
    const presence = presenceOf(READY);

    expect(describeAgents(presence, [questionThat("waiting")], 0).words).toBe("Sent to Helper");
    expect(describeAgents(presence, [questionThat("looking", "Helper")], 0).words).toBe(
      "Helper is looking",
    );
    expect(describeAgents(presence, [], 1).words).toBe("1 new answer");
  });

  it("does not claim a question is on its way to an agent that is gone", () => {
    expect(describeAgents(presenceOf(CONNECTED), [questionThat("waiting")], 0).words).toBe(
      "Terminal is connected",
    );
  });
});
