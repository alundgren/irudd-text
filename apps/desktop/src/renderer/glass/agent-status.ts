import type { AgentPresence, KnownAgent, Question } from "@irudd-text/authority";

export type AgentMood = "none" | "calm" | "busy" | "news";

export interface AgentStatus {
  readonly mood: AgentMood;
  readonly words: string;
}

function answersInWords(count: number): string {
  return count === 1 ? "1 new answer" : `${count} new answers`;
}

export function receiverOf(
  agents: readonly KnownAgent[],
  wantedAgentId: string | undefined,
): KnownAgent | undefined {
  const receivers = agents.filter((agent) => agent.takesMarks);
  return receivers.find((agent) => agent.agentId === wantedAgentId) ?? receivers[0];
}

export function describeAgents(
  { agents }: AgentPresence,
  questions: readonly Question[],
  unseenAnswers: number,
): AgentStatus {
  if (unseenAnswers > 0) {
    return { mood: "news", words: answersInWords(unseenAnswers) };
  }
  const looking = questions.find((question) => question.status === "looking");
  if (looking) {
    return { mood: "busy", words: `${looking.agentName ?? "Agent"} is looking` };
  }
  const receivers = agents.filter((agent) => agent.takesMarks);
  const sentTo = receivers.find((agent) =>
    questions.some(({ status, agentId }) => status === "waiting" && agentId === agent.agentId),
  );
  if (sentTo) {
    return { mood: "busy", words: `Sent to ${sentTo.name}` };
  }
  const [receiver] = receivers;
  if (receiver) {
    return { mood: "calm", words: `${receiver.name} is ready` };
  }
  const [connected] = agents;
  if (!connected) {
    return { mood: "none", words: "Connect an agent" };
  }
  return {
    mood: "calm",
    words:
      agents.length > 1
        ? `${agents.length} agents are connected`
        : `${connected.name} is connected`,
  };
}
