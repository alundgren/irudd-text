import type { AgentPresence, Question } from "@irudd-text/authority";

export type AgentMood = "none" | "calm" | "busy" | "news" | "stuck";

export interface AgentStatus {
  readonly mood: AgentMood;
  readonly words: string;
}

function answersInWords(count: number): string {
  return count === 1 ? "1 new answer" : `${count} new answers`;
}

function namesInWords(names: readonly string[]): string {
  return names.length > 1 ? `${names.length} agents` : (names[0] ?? "Agent");
}

export function describeAgents(
  { agents }: AgentPresence,
  questions: readonly Question[],
  unseenAnswers: number,
): AgentStatus {
  if (unseenAnswers > 0) {
    return { mood: "news", words: answersInWords(unseenAnswers) };
  }
  const isListening = agents.some((agent) => agent.listening);
  const looking = questions.find((question) => question.status === "looking");
  if (looking && agents.some((agent) => agent.name === looking.agentName)) {
    return { mood: "busy", words: `${looking.agentName ?? "Agent"} is looking` };
  }
  if (looking || questions.some((question) => question.status === "waiting")) {
    return isListening && !looking
      ? { mood: "busy", words: "Sent" }
      : { mood: "stuck", words: "Waiting for an agent" };
  }
  if (agents.length === 0) {
    return { mood: "none", words: "Connect an agent" };
  }
  const names = namesInWords(
    agents.filter((agent) => agent.listening || !isListening).map((agent) => agent.name),
  );
  const isMany = names.endsWith(" agents");
  return {
    mood: "calm",
    words: `${names} ${isMany ? "are" : "is"} ${isListening ? "ready" : "connected"}`,
  };
}
