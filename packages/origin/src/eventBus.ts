import { matchesFilter } from "./events.js";
import type { EventEnvelope, EventFilter } from "./events.js";

interface BusOptions {
  subscriberQueueLimit?: number;
}

interface Subscriber {
  filter: EventFilter;
  queue: EventEnvelope[];
  resolvers: Array<(env: EventEnvelope | null) => void>;
  closed: boolean;
}

const DEFAULT_QUEUE_LIMIT = 1000;

export class EventBus {
  private readonly subscribers = new Set<Subscriber>();
  private readonly queueLimit: number;
  private closed = false;

  constructor(opts: BusOptions = {}) {
    this.queueLimit = opts.subscriberQueueLimit ?? DEFAULT_QUEUE_LIMIT;
  }

  publish(env: EventEnvelope): void {
    if (this.closed) return;
    for (const sub of this.subscribers) {
      if (!matchesFilter(env, sub.filter)) continue;
      const waiter = sub.resolvers.shift();
      if (waiter) {
        waiter(env);
        continue;
      }
      sub.queue.push(env);
      if (sub.queue.length > this.queueLimit) sub.queue.shift();
    }
  }

  subscribe(filter: EventFilter): AsyncIterable<EventEnvelope> {
    const sub: Subscriber = { filter, queue: [], resolvers: [], closed: false };
    this.subscribers.add(sub);

    const bus = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<EventEnvelope>> {
            if (sub.queue.length > 0) {
              return { value: sub.queue.shift()!, done: false };
            }
            if (sub.closed || bus.closed) {
              return { value: undefined as never, done: true };
            }
            const next = await new Promise<EventEnvelope | null>((resolve) => {
              sub.resolvers.push(resolve);
            });
            if (next === null) return { value: undefined as never, done: true };
            return { value: next, done: false };
          },
          async return(): Promise<IteratorResult<EventEnvelope>> {
            sub.closed = true;
            for (const r of sub.resolvers) r(null);
            sub.resolvers.length = 0;
            bus.subscribers.delete(sub);
            return { value: undefined as never, done: true };
          },
        };
      },
    };
  }

  close(): void {
    this.closed = true;
    for (const sub of this.subscribers) {
      for (const r of sub.resolvers) r(null);
      sub.resolvers.length = 0;
      sub.closed = true;
    }
    this.subscribers.clear();
  }
}
