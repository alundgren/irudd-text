export interface PendingDelivery {
  readonly label: string;
  readonly deliver: () => void;
  readonly isReady?: (() => boolean) | undefined;
}

interface QueuedDelivery extends PendingDelivery {
  readonly queuedOrder: number;
}

const EVENT_LOOP_TURNS_UNTIL_WAITING_WORK_STARTS = 5;

export async function waitForPendingWork(): Promise<void> {
  for (let turn = 0; turn < EVENT_LOOP_TURNS_UNTIL_WAITING_WORK_STARTS; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

export class DeliveryScheduler {
  private readonly lanes = new Map<string, QueuedDelivery[]>();
  private nextQueuedOrder = 0;

  enqueue(lane: string, delivery: PendingDelivery): void {
    const queue = this.lanes.get(lane) ?? [];
    queue.push({ ...delivery, queuedOrder: this.nextQueuedOrder++ });
    this.lanes.set(lane, queue);
  }

  get pendingCount(): number {
    let count = 0;
    for (const queue of this.lanes.values()) {
      count += queue.length;
    }
    return count;
  }

  pendingLabels(): readonly string[] {
    return [...this.lanes.values()].flat().map((delivery) => delivery.label);
  }

  deliverFromReadyLane(choiceFraction: number): string | undefined {
    const readyLanes = this.readyLaneNames();
    if (readyLanes.length === 0) {
      return undefined;
    }
    const chosen =
      readyLanes[Math.min(readyLanes.length - 1, Math.floor(choiceFraction * readyLanes.length))]!;
    return this.deliverHeadOf(chosen);
  }

  deliverOldestReady(): string | undefined {
    let oldestLane: string | undefined;
    let oldestOrder = Number.POSITIVE_INFINITY;
    for (const lane of this.readyLaneNames()) {
      const head = this.lanes.get(lane)![0]!;
      if (head.queuedOrder < oldestOrder) {
        oldestOrder = head.queuedOrder;
        oldestLane = lane;
      }
    }
    return oldestLane === undefined ? undefined : this.deliverHeadOf(oldestLane);
  }

  deliverOldestReadyLabelled(label: string): string | undefined {
    let oldestLane: string | undefined;
    let oldestOrder = Number.POSITIVE_INFINITY;
    for (const lane of this.readyLaneNames()) {
      const head = this.lanes.get(lane)![0]!;
      if (head.label === label && head.queuedOrder < oldestOrder) {
        oldestOrder = head.queuedOrder;
        oldestLane = lane;
      }
    }
    return oldestLane === undefined ? undefined : this.deliverHeadOf(oldestLane);
  }

  readyLabels(): readonly string[] {
    return this.readyLaneNames().map((lane) => this.lanes.get(lane)![0]!.label);
  }

  private readyLaneNames(): readonly string[] {
    const ready: string[] = [];
    for (const [lane, queue] of this.lanes) {
      const head = queue[0];
      if (head && (head.isReady === undefined || head.isReady())) {
        ready.push(lane);
      }
    }
    return ready.sort();
  }

  private deliverHeadOf(lane: string): string {
    const queue = this.lanes.get(lane)!;
    const head = queue.shift()!;
    if (queue.length === 0) {
      this.lanes.delete(lane);
    }
    head.deliver();
    return head.label;
  }
}
