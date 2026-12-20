import {
  dispatchAuthorityMethod,
  type AuthorityEvent,
  type AuthorityService,
} from "@irudd-text/authority";
import { HUMAN_ACTOR_ID } from "@irudd-text/core";
import type { DeliveryScheduler } from "../engine/delivery-scheduler.ts";

const SIMULATED_AGENT_ACTOR_ID = "agent:simulated:1";
const RENDERER_REQUESTS = "1 renderer to authority";
const RENDERER_REPLIES = "2 authority replies to renderer";
const RENDERER_EVENTS = "3 authority events to renderer";
const AGENT_REQUESTS = "4 agent to authority";
const AGENT_REPLIES = "5 authority replies to agent";

function throughTheWire<Value>(value: Value): Value {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as Value);
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export class ScheduledWire {
  private readonly scheduler: DeliveryScheduler;
  private readonly authority: AuthorityService;
  private readonly eventListeners = new Set<(event: AuthorityEvent) => void>();
  private eventsProduced = 0;
  private eventsDelivered = 0;

  constructor(scheduler: DeliveryScheduler, authority: AuthorityService) {
    this.scheduler = scheduler;
    this.authority = authority;
    authority.subscribe((event) => {
      this.eventsProduced++;
      const wireEvent = throughTheWire(event);
      scheduler.enqueue(RENDERER_EVENTS, {
        label: `event ${event.kind}`,
        deliver: () => {
          this.eventsDelivered++;
          for (const listener of this.eventListeners) {
            listener(wireEvent);
          }
        },
      });
    });
  }

  onEventForRenderer(listener: (event: AuthorityEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  callFromRenderer<Result>(method: string, params: unknown): Promise<Result> {
    return new Promise<Result>((resolve, reject) => {
      const wireParams = throughTheWire(params);
      const reply = (settle: () => void): void => {
        const eventsProducedBeforeReply = this.eventsProduced;
        this.scheduler.enqueue(RENDERER_REPLIES, {
          label: `reply to renderer for ${method}`,
          isReady: () => this.eventsDelivered >= eventsProducedBeforeReply,
          deliver: settle,
        });
      };
      this.scheduler.enqueue(RENDERER_REQUESTS, {
        label: `renderer calls ${method}`,
        deliver: () => {
          dispatchAuthorityMethod(this.authority, HUMAN_ACTOR_ID, method, wireParams).then(
            (result) => {
              reply(() => {
                resolve(throughTheWire(result) as Result);
              });
            },
            (error: unknown) => {
              reply(() => {
                reject(asError(error));
              });
            },
          );
        },
      });
    });
  }

  callFromAgent<Result>(method: string, params: unknown): Promise<Result> {
    return new Promise<Result>((resolve, reject) => {
      const wireParams = throughTheWire(params);
      this.scheduler.enqueue(AGENT_REQUESTS, {
        label: `agent calls ${method}`,
        deliver: () => {
          dispatchAuthorityMethod(
            this.authority,
            SIMULATED_AGENT_ACTOR_ID,
            method,
            wireParams,
          ).then(
            (result) => {
              this.scheduler.enqueue(AGENT_REPLIES, {
                label: `reply to agent for ${method}`,
                deliver: () => {
                  resolve(throughTheWire(result) as Result);
                },
              });
            },
            (error: unknown) => {
              this.scheduler.enqueue(AGENT_REPLIES, {
                label: `error reply to agent for ${method}`,
                deliver: () => {
                  reject(asError(error));
                },
              });
            },
          );
        },
      });
    });
  }
}
