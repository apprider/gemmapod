import { test } from "node:test";
import assert from "node:assert/strict";
import { EventBus } from "./eventBus.js";
import type { ChatEvent, EventEnvelope } from "./events.js";

function chatEvent(content: string): EventEnvelope {
  return {
    scope: "conversation",
    podId: "podA",
    peerId: "peerX",
    event: { id: "1", type: "user", content, timestamp: 0 },
  };
}

test("subscribers only receive envelopes that match their filter", async () => {
  const bus = new EventBus();
  const aReceived: EventEnvelope[] = [];
  const bReceived: EventEnvelope[] = [];

  const subA = bus.subscribe({ scope: "conversation", podId: "podA", peerId: "peerX" });
  const subB = bus.subscribe({ scope: "conversation", podId: "podB", peerId: "peerX" });

  const drainA = (async () => { for await (const env of subA) aReceived.push(env); })();
  const drainB = (async () => { for await (const env of subB) bReceived.push(env); })();

  bus.publish(chatEvent("hello A"));
  bus.publish({
    scope: "conversation",
    podId: "podB",
    peerId: "peerX",
    event: { id: "2", type: "user", content: "hello B", timestamp: 0 },
  });

  await new Promise(r => setTimeout(r, 10));
  bus.close();
  await Promise.all([drainA, drainB]);

  assert.equal(aReceived.length, 1);
  assert.equal((aReceived[0]!.event as ChatEvent).content, "hello A");
  assert.equal(bReceived.length, 1);
  assert.equal((bReceived[0]!.event as ChatEvent).content, "hello B");
});

test("scope=all receives every envelope", async () => {
  const bus = new EventBus();
  const all: EventEnvelope[] = [];
  const sub = bus.subscribe({ scope: "all" });
  const drain = (async () => { for await (const env of sub) all.push(env); })();

  bus.publish(chatEvent("c1"));
  bus.publish({
    scope: "pod",
    podId: "podA",
    event: { id: "p", type: "pod_running", message: "ok", timestamp: 0 },
  });
  bus.publish({
    scope: "supervisor",
    event: { id: "s", type: "supervisor_ready", message: "ok", timestamp: 0 },
  });

  await new Promise(r => setTimeout(r, 10));
  bus.close();
  await drain;

  assert.equal(all.length, 3);
});

test("drops oldest when subscriber falls behind", async () => {
  const bus = new EventBus({ subscriberQueueLimit: 3 });
  const sub = bus.subscribe({ scope: "all" });

  for (let i = 0; i < 10; i++) bus.publish(chatEvent(`msg ${i}`));

  const collected: EventEnvelope[] = [];
  const drain = (async () => {
    for await (const env of sub) {
      collected.push(env);
      if (collected.length >= 3) break;
    }
  })();
  await drain;

  assert.equal(collected.length, 3);
  assert.equal((collected[0]!.event as ChatEvent).content, "msg 7");
  assert.equal((collected[2]!.event as ChatEvent).content, "msg 9");
});
