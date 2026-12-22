import type { AgentPresence } from "./desk-schemas.ts";

const STILL_LISTENING_AFTER_MS = 3_000;

interface Waiter<Work> {
  readonly deliver: (work: Work | undefined) => void;
}

interface ConnectedAgent<Work> {
  name: string;
  readonly waiters: Set<Waiter<Work>>;
  stoppedWaitingTimer: ReturnType<typeof setTimeout> | undefined;
}

export class AgentsListening<Work> {
  private readonly agents = new Map<string, ConnectedAgent<Work>>();
  private readonly onChange: (presence: AgentPresence) => void;

  constructor(onChange: (presence: AgentPresence) => void) {
    this.onChange = onChange;
  }

  get presence(): AgentPresence {
    return {
      agents: [...this.agents.values()].map((agent) => ({
        name: agent.name,
        listening: agent.waiters.size > 0 || agent.stoppedWaitingTimer !== undefined,
      })),
    };
  }

  isConnected(actorId: string): boolean {
    return this.agents.has(actorId);
  }

  nameOf(actorId: string): string {
    return this.agents.get(actorId)?.name ?? "The agent";
  }

  connect(actorId: string, name: string): void {
    this.agents.set(actorId, { name, waiters: new Set(), stoppedWaitingTimer: undefined });
    this.onChange(this.presence);
  }

  rename(actorId: string, name: string): void {
    const agent = this.agents.get(actorId);
    if (agent && agent.name !== name) {
      agent.name = name;
      this.onChange(this.presence);
    }
  }

  disconnect(actorId: string): void {
    const agent = this.agents.get(actorId);
    if (!agent) {
      return;
    }
    clearTimeout(agent.stoppedWaitingTimer);
    this.agents.delete(actorId);
    for (const waiter of agent.waiters) {
      waiter.deliver(undefined);
    }
    this.onChange(this.presence);
  }

  wait(actorId: string, waitMs: number): Promise<Work | undefined> {
    const agent = this.agents.get(actorId);
    if (!agent) {
      return Promise.resolve(undefined);
    }
    clearTimeout(agent.stoppedWaitingTimer);
    agent.stoppedWaitingTimer = undefined;
    return new Promise((resolve) => {
      const waiter: Waiter<Work> = {
        deliver: (work) => {
          clearTimeout(timer);
          agent.waiters.delete(waiter);
          if (this.agents.get(actorId) === agent) {
            this.expectAnotherWait(agent, work !== undefined);
          }
          resolve(work);
        },
      };
      const timer = setTimeout(() => waiter.deliver(undefined), waitMs);
      agent.waiters.add(waiter);
      this.onChange(this.presence);
    });
  }

  offer(makeWork: (actorId: string) => Work): boolean {
    for (const [actorId, agent] of this.agents) {
      const waiter = agent.waiters.values().next().value;
      if (waiter) {
        waiter.deliver(makeWork(actorId));
        return true;
      }
    }
    return false;
  }

  close(): void {
    for (const actorId of this.agents.keys()) {
      this.disconnect(actorId);
    }
  }

  private expectAnotherWait(agent: ConnectedAgent<Work>, gotWork: boolean): void {
    clearTimeout(agent.stoppedWaitingTimer);
    agent.stoppedWaitingTimer = undefined;
    if (!gotWork) {
      agent.stoppedWaitingTimer = setTimeout(() => {
        agent.stoppedWaitingTimer = undefined;
        this.onChange(this.presence);
      }, STILL_LISTENING_AFTER_MS);
      agent.stoppedWaitingTimer.unref?.();
    }
    this.onChange(this.presence);
  }
}
