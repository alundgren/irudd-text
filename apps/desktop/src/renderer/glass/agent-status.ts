import type { AgentPresence, KnownAgent, Question } from "@irudd-text/authority";

export interface WorkingNotice {
  readonly key: string;
  readonly questionId: string;
  readonly words: string;
}

export interface AskAgainTarget {
  readonly agent: KnownAgent;
  readonly isDifferent: boolean;
}

export function agentsHere(agents: readonly KnownAgent[]): readonly KnownAgent[] {
  return agents.filter((agent) => agent.place !== "elsewhere");
}

export function receiversHere(agents: readonly KnownAgent[]): readonly KnownAgent[] {
  return agents.filter((agent) => agent.place !== "elsewhere" && agent.takesMarks);
}

export function receiverOf(
  agents: readonly KnownAgent[],
  wantedAgentId: string | undefined,
): KnownAgent | undefined {
  const receivers = receiversHere(agents);
  if (wantedAgentId !== undefined) {
    return receivers.find((agent) => agent.agentId === wantedAgentId);
  }
  return receivers.length === 1 ? receivers[0] : undefined;
}

export function askAgainTargetOf(
  agents: readonly KnownAgent[],
  originalAgentId: string | undefined,
): AskAgainTarget | undefined {
  const receivers = receiversHere(agents);
  if (originalAgentId !== undefined) {
    const same = receivers.find((agent) => agent.agentId === originalAgentId);
    if (same) {
      return { agent: same, isDifferent: false };
    }
  }
  if (receivers.length === 1) {
    return { agent: receivers[0]!, isDifferent: true };
  }
  return undefined;
}

export function nameOfAgent(agent: KnownAgent): string {
  const base = agent.chatTitle === undefined ? agent.name : `${agent.name}: ${agent.chatTitle}`;
  return agent.place === "visitor" && agent.folderName !== undefined
    ? `${base} (${agent.folderName})`
    : base;
}

export function workingNoticeOf(
  { agents }: AgentPresence,
  questions: readonly Question[],
  folderId: string | null,
): WorkingNotice | undefined {
  const inRoom = questions.filter((question) => question.folderId === folderId);
  const looking = inRoom.find((question) => question.status === "looking");
  if (looking) {
    return {
      key: `${looking.questionId}:looking`,
      questionId: looking.questionId,
      words: `${looking.agentName ?? "Agent"} is looking`,
    };
  }
  const receivers = receiversHere(agents);
  for (const question of inRoom) {
    if (question.status !== "waiting") {
      continue;
    }
    const receiver = receivers.find((agent) => agent.agentId === question.agentId);
    if (receiver) {
      return {
        key: `${question.questionId}:waiting`,
        questionId: question.questionId,
        words: `Sent to ${receiver.name}`,
      };
    }
  }
  return undefined;
}
