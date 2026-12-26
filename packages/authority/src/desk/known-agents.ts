import type { T3Chat } from "../chats/t3-chat.ts";
import type { ChatDetails } from "../chats/t3-command.ts";
import { checkoutRootOf, folderNameOf } from "./checkout-root.ts";
import type { AgentPlace, AgentPresence } from "./desk-schemas.ts";

const TITLE_STAYS_FRESH_MS = 60_000;

interface KnownAgent {
  readonly agentId: string;
  readonly chat: T3Chat | undefined;
  readonly connections: Set<string>;
  name: string;
  title: string | undefined;
  workingFolder: string | undefined;
  checkoutRoot: string | undefined;
  folderName: string | undefined;
  isReachable: boolean;
  isClosedChat: boolean;
  isSubagent: boolean;
  visitedInRoom: boolean;
  checkedAtMs: number;
}

export interface KnownAgentsOptions {
  readonly readChatDetails: (chat: T3Chat) => Promise<ChatDetails>;
  readonly onChange: (presence: AgentPresence) => void;
}

function agentIdOfChat(chat: T3Chat): string {
  return `t3:${chat.threadId}`;
}

function folderMetadata(folder: string | undefined) {
  return {
    workingFolder: folder,
    checkoutRoot: folder ? checkoutRootOf(folder) : undefined,
    folderName: folder ? folderNameOf(folder) : undefined,
  };
}

function createKnownAgent(
  actorId: string,
  name: string,
  chat: T3Chat | undefined,
  workingFolder: string | undefined,
  before: KnownAgent | undefined,
): KnownAgent {
  if (before) {
    return {
      ...before,
      chat,
      connections: new Set(before.connections).add(actorId),
      name,
      ...folderMetadata(workingFolder ?? before.workingFolder),
      checkedAtMs: 0,
    };
  }
  return {
    agentId: chat ? agentIdOfChat(chat) : actorId,
    chat,
    connections: new Set([actorId]),
    name,
    title: undefined,
    ...folderMetadata(workingFolder),
    isReachable: false,
    isClosedChat: false,
    isSubagent: false,
    visitedInRoom: false,
    checkedAtMs: 0,
  };
}

export class KnownAgents {
  private readonly options: KnownAgentsOptions;
  private latestFirst: readonly KnownAgent[] = [];
  private currentFolderPath: string | undefined;
  private currentCheckout: string | undefined;
  private lastPresence = "";
  private isClosed = false;

  constructor(options: KnownAgentsOptions, initialFolderPath?: string) {
    this.options = options;
    this.currentFolderPath = initialFolderPath;
    this.currentCheckout = initialFolderPath ? checkoutRootOf(initialFolderPath) : undefined;
    this.lastPresence = JSON.stringify(this.presence);
  }

  get presence(): AgentPresence {
    const agents = this.latestFirst
      .filter(
        (agent) =>
          !agent.isSubagent &&
          (agent.connections.size > 0 || (agent.isReachable && !agent.isClosedChat)),
      )
      .map((agent) => {
        const place = this.placeOf(agent);
        return {
          agentId: agent.agentId,
          name: agent.name,
          takesMarks: agent.isReachable && !agent.isClosedChat,
          place,
          ...(agent.title === undefined ? {} : { chatTitle: agent.title }),
          ...(agent.folderName === undefined ? {} : { folderName: agent.folderName }),
        };
      });
    return {
      canSendMarks: agents.some((agent) => agent.place !== "elsewhere" && agent.takesMarks),
      agents,
    };
  }

  setFolder(folderPath: string | undefined): void {
    if (folderPath === this.currentFolderPath) {
      return;
    }
    this.currentFolderPath = folderPath;
    this.currentCheckout = folderPath ? checkoutRootOf(folderPath) : undefined;
    for (const agent of this.latestFirst) {
      agent.visitedInRoom = false;
    }
    this.changed();
    for (const agent of this.latestFirst) {
      if (this.placeOf(agent) === "resident") {
        this.check(agent);
      }
    }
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
    if (
      !agent?.chat ||
      !agent.isReachable ||
      agent.isClosedChat ||
      agent.isSubagent ||
      this.placeOf(agent) === "elsewhere"
    ) {
      return undefined;
    }
    return { chat: agent.chat, name: agent.name };
  }

  connect(actorId: string, name: string, chat: T3Chat | undefined, workingFolder?: string): void {
    const agentId = chat ? agentIdOfChat(chat) : actorId;
    const before = this.latestFirst.find((known) => known.agentId === agentId);
    const agent = createKnownAgent(actorId, name, chat, workingFolder, before);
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
    const entered = !agent.isSubagent && !agent.visitedInRoom;
    if (entered) {
      agent.visitedInRoom = true;
    }
    if (this.latestFirst[0] !== agent || entered) {
      this.latestFirst = [agent, ...this.latestFirst.filter((known) => known !== agent)];
      this.changed();
    }
    this.check(agent);
  }

  invite(agentId: string): void {
    const agent = this.latestFirst.find((known) => known.agentId === agentId);
    if (!agent || agent.isSubagent || agent.visitedInRoom) {
      return;
    }
    agent.visitedInRoom = true;
    this.latestFirst = [agent, ...this.latestFirst.filter((known) => known !== agent)];
    this.changed();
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

  private placeOf(agent: KnownAgent): AgentPlace {
    if (this.currentCheckout !== undefined && agent.checkoutRoot === this.currentCheckout) {
      return "resident";
    }
    if (agent.visitedInRoom && !agent.isSubagent) {
      return "visitor";
    }
    return "elsewhere";
  }

  private withConnection(actorId: string): KnownAgent | undefined {
    return this.latestFirst.find((agent) => agent.connections.has(actorId));
  }

  private check(agent: KnownAgent): void {
    if (!agent.chat || Date.now() - agent.checkedAtMs < TITLE_STAYS_FRESH_MS) {
      return;
    }
    agent.checkedAtMs = Date.now();
    const learn = (
      isReachable: boolean,
      title: string | undefined,
      isClosedChat: boolean,
      isSubagent: boolean,
    ): void => {
      agent.isReachable = isReachable;
      agent.title = title;
      agent.isClosedChat = isClosedChat;
      agent.isSubagent = isSubagent;
      if (isSubagent) {
        agent.visitedInRoom = false;
      }
      this.changed();
    };
    this.options.readChatDetails(agent.chat).then(
      ({ title, isClosed, isSubagent }) => learn(true, title, isClosed, isSubagent),
      () => learn(false, agent.title, agent.isClosedChat, agent.isSubagent),
    );
  }

  private changed(): void {
    if (this.isClosed) {
      return;
    }
    this.latestFirst = this.latestFirst.filter(
      (agent) => agent.connections.size > 0 || (agent.chat !== undefined && !agent.isClosedChat),
    );
    const presence = JSON.stringify(this.presence);
    if (presence === this.lastPresence) {
      return;
    }
    this.lastPresence = presence;
    this.options.onChange(this.presence);
  }
}
