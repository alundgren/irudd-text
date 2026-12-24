import { describe, expect, it } from "vite-plus/test";
import type { AgentPresence, Question } from "@irudd-text/authority";
import { describeAgents } from "../apps/desktop/src/renderer/glass/agent-status.ts";

function presenceOf(...agents: AgentPresence["agents"]): AgentPresence {
  return { agents };
}

function questionThat(status: Question["status"], agentName?: string): Question {
  return {
    questionId: "q",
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

const READY = { name: "Helper", listening: true };

describe("what the bar says about agents", () => {
  it("offers to connect one when there is none", () => {
    expect(describeAgents(presenceOf(), [], 0).words).toBe("Connect an agent");
  });

  it("says who is ready", () => {
    expect(describeAgents(presenceOf(READY), [], 0).words).toBe("Helper is ready");
    expect(describeAgents(presenceOf(READY, { ...READY, name: "Other" }), [], 0).words).toBe(
      "2 agents are ready",
    );
  });

  it("follows a question from sent to looking to answered", () => {
    const presence = presenceOf(READY);

    expect(describeAgents(presence, [questionThat("waiting")], 0).words).toBe("Sent");
    expect(describeAgents(presence, [questionThat("looking", "Helper")], 0).words).toBe(
      "Helper is looking",
    );
    expect(describeAgents(presence, [], 1).words).toBe("1 new answer");
  });

  it("admits that nobody is working on it when the agent has left", () => {
    expect(describeAgents(presenceOf(), [questionThat("looking", "Helper")], 0)).toEqual({
      mood: "stuck",
      words: "Waiting for an agent",
    });
  });
});
