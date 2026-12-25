import type { T3Chat } from "../chats/t3-chat.ts";
import type { AgentPresence, RememberedChat } from "./desk-schemas.ts";

const MOST_CHATS_REMEMBERED = 8;
const TITLE_STAYS_FRESH_MS = 60_000;

interface KnownAgent {
  readonly agentId: string;
  readonly chat: T3Chat | undefined;
  readonly connections: Set<string>;
  name: string;
  title: string | undefined;
  isReachable: boolean;
  checkedAtMs: number;
}

export interface KnownAgentsOptions {
  readonly readChatTitle: (chat: T3Chat) => Promise<string>;
  readonly rememberChats: (chats: readonly RememberedChat[]) => void;
  readonly onChange: (presence: AgentPresence) => void;
}

function agentIdOfChat(chat: T3Chat): string {
  return `t3:${chat.threadId}`;
}

export class KnownAgents {
  private readonly options: KnownAgentsOptions;
  private latestFirst: readonly KnownAgent[] = [];
  private lastPresence = "";
  private isClosed = false;

  constructor(options: KnownAgentsOptions, remembered: readonly RememberedChat[]) {
    this.options = options;
    this.latestFirst = remembered.map(({ chat, name, title }) => ({
      agentId: agentIdOfChat(chat),
      chat,
      connections: new Set(),
      name,
      title,
      isReachable: false,
      checkedAtMs: 0,
    }));
    this.lastPresence = JSON.stringify(this.presence);
    this.latestFirst.forEach((agent) => this.check(agent));
  }

  get presence(): AgentPresence {
    return {
      canSendMarks: this.latestFirst.some((agent) => agent.isReachable),
      agents: this.latestFirst
        .filter((agent) => agent.connections.size > 0 || agent.isReachable)
        .map(({ agentId, name, title, isReachable }) => ({
          agentId,
          name,
          takesMarks: isReachable,
          ...(title === undefined ? {} : { chatTitle: title }),
        })),
    };
  }

  isConnected(actorId: string): boolean {
    return this.withConnection(actorId) !== undefined;
  }

  agentIdOf(actorId: string): string | undefined {
    return this.withConnection(actorId)?.agentId;
  }

  nameOf(actorId: string): string {
    return this.withConnection(actorId)?.name ?? "The agent";
  }

  reachableChat(agentId: string): { readonly chat: T3Chat; readonly name: string } | undefined {
    const agent = this.latestFirst.find((known) => known.agentId === agentId);
    return agent?.chat && agent.isReachable ? { chat: agent.chat, name: agent.name } : undefined;
  }

  connect(actorId: string, name: string, chat: T3Chat | undefined): void {
    const agentId = chat ? agentIdOfChat(chat) : actorId;
    const before = this.latestFirst.find((known) => known.agentId === agentId);
    const agent: KnownAgent = {
      agentId,
      chat,
      connections: new Set(before?.connections).add(actorId),
      name,
      title: before?.title,
      isReachable: before?.isReachable ?? false,
      checkedAtMs: 0,
    };
    this.latestFirst = [agent, ...this.latestFirst.filter((known) => known !== before)];
    this.changed();
    this.check(agent);
  }

  rename(actorId: string, name: string): void {
    const agent = this.withConnection(actorId);
    if (agent && agent.name !== name) {
      agent.name = name;
      this.changed();
    }
  }

  acted(actorId: string): void {
    const agent = this.withConnection(actorId);
    if (!agent) {
      return;
    }
    if (this.latestFirst[0] !== agent) {
      this.latestFirst = [agent, ...this.latestFirst.filter((known) => known !== agent)];
      this.changed();
    }
    this.check(agent);
  }

  disconnect(actorId: string): void {
    const agent = this.withConnection(actorId);
    if (!agent) {
      return;
    }
    agent.connections.delete(actorId);
    this.changed();
  }

  close(): void {
    this.isClosed = true;
  }

  private withConnection(actorId: string): KnownAgent | undefined {
    return this.latestFirst.find((agent) => agent.connections.has(actorId));
  }

  private check(agent: KnownAgent): void {
    if (!agent.chat || Date.now() - agent.checkedAtMs < TITLE_STAYS_FRESH_MS) {
      return;
    }
    agent.checkedAtMs = Date.now();
    const learn = (isReachable: boolean, title: string | undefined): void => {
      agent.isReachable = isReachable;
      agent.title = title;
      this.changed();
    };
    this.options.readChatTitle(agent.chat).then(
      (title) => learn(true, title),
      () => learn(false, agent.title),
    );
  }

  private changed(): void {
    if (this.isClosed) {
      return;
    }
    const chats = this.latestFirst.filter((agent) => agent.chat !== undefined);
    const forgotten = new Set(chats.slice(MOST_CHATS_REMEMBERED));
    this.latestFirst = this.latestFirst.filter(
      (agent) => agent.connections.size > 0 || (agent.chat !== undefined && !forgotten.has(agent)),
    );
    const presence = JSON.stringify(this.presence);
    if (presence === this.lastPresence) {
      return;
    }
    this.lastPresence = presence;
    this.options.rememberChats(
      chats
        .slice(0, MOST_CHATS_REMEMBERED)
        .flatMap(({ chat, name, title }) =>
          chat ? [{ chat, name, ...(title === undefined ? {} : { title }) }] : [],
        ),
    );
    this.options.onChange(this.presence);
  }
}
