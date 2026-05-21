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

// Per-subscriber bound. Bursts of pod events during reconnect storms or
// chat-stream backfills must not OOM the supervisor. 1000 envelopes ≈
// ~1MB of memory per slow subscriber at typical event size.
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
    // Snapshot to make re-entrant publish() inside a resolver safe.
    for (const sub of Array.from(this.subscribers)) {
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
    if (this.closed) {
      return {
        [Symbol.asyncIterator]: () => ({
          async next(): Promise<IteratorResult<EventEnvelope, undefined>> { return { value: undefined, done: true as const }; },
          async return(): Promise<IteratorResult<EventEnvelope, undefined>> { return { value: undefined, done: true as const }; },
        }),
      } as AsyncIterable<EventEnvelope>;
    }
    const sub: Subscriber = { filter, queue: [], resolvers: [], closed: false };
    this.subscribers.add(sub);

    const bus = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<EventEnvelope, undefined>> {
            if (sub.queue.length > 0) {
              return { value: sub.queue.shift()!, done: false };
            }
            if (sub.closed || bus.closed) {
              return { value: undefined, done: true };
            }
            const next = await new Promise<EventEnvelope | null>((resolve) => {
              sub.resolvers.push(resolve);
            });
            if (next === null) return { value: undefined, done: true };
            return { value: next, done: false };
          },
          async return(): Promise<IteratorResult<EventEnvelope, undefined>> {
            sub.closed = true;
            for (const r of sub.resolvers) r(null);
            sub.resolvers.length = 0;
            bus.subscribers.delete(sub);
            return { value: undefined, done: true };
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
