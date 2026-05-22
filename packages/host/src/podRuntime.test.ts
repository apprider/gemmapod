import { test } from "node:test";
import assert from "node:assert/strict";
import { EventBus } from "./eventBus.js";
import { PodRuntime } from "./podRuntime.js";
import type { SupervisorAdapter } from "./supervisorAdapter.js";
import type { EventEnvelope } from "./events.js";
import type { ConversationStore } from "./conversationStore.js";

function fakeAdapter(bus: EventBus): SupervisorAdapter {
  return {
    ollamaUrl: "http://localhost:11434",
    emitEvent: (env) => bus.publish(env),
    conversationStore: () => ({}) as unknown as ConversationStore,
  };
}

const minimalConfig = (podId: string) => ({
  podId,
  podDir: `/tmp/${podId}`,
  manifest: {
    name: podId,
    systemPrompt: "test",
    ownerPublicKey: "",
    signature: "",
    raw: {},
  },
  signalUrl: "ws://localhost:0/signal",
  model: "test-model",
});

test("PodRuntime cannot emit events tagged with another pod's id", async () => {
  const bus = new EventBus();
  const adapter = fakeAdapter(bus);

  const podA = new PodRuntime(minimalConfig("A"), adapter);
  const podB = new PodRuntime(minimalConfig("B"), adapter);

  const aOnly = bus.subscribe({ scope: "pod", podId: "A" });
  const bOnly = bus.subscribe({ scope: "pod", podId: "B" });

  const aReceived: EventEnvelope[] = [];
  const bReceived: EventEnvelope[] = [];
  const drainA = (async () => { for await (const e of aOnly) aReceived.push(e); })();
  const drainB = (async () => { for await (const e of bOnly) bReceived.push(e); })();

  podA.emitPodEvent({ id: "1", type: "pod_running", message: "hi", timestamp: 0 });
  podB.emitPodEvent({ id: "2", type: "pod_running", message: "hi", timestamp: 0 });

  await new Promise(r => setTimeout(r, 10));
  bus.close();
  await Promise.all([drainA, drainB]);

  assert.equal(aReceived.length, 1);
  assert.equal(bReceived.length, 1);
  assert.equal(aReceived[0]!.scope, "pod");
  if (aReceived[0]!.scope === "pod") assert.equal(aReceived[0]!.podId, "A");
  if (bReceived[0]!.scope === "pod") assert.equal(bReceived[0]!.podId, "B");
});

test("scheduleReconnect caps backoff at 5 minutes", async () => {
  const { PodRuntime } = await import("./podRuntime.js");
  const events: unknown[] = [];
  const runtime = new (PodRuntime as any)(
    {
      podId: "p1",
      podDir: "/tmp/p1",
      manifest: { name: "p1", systemPrompt: "", ownerPublicKey: "", signature: "", raw: {} },
      signalUrl: "ws://127.0.0.1:1",
      model: "gemma4:e4b",
    },
    {
      ollamaUrl: "http://localhost:11434",
      emitEvent: (e: unknown) => events.push(e),
      conversationStore: () => ({ get: () => undefined, set: () => {} }),
    },
  );
  (runtime as any).reconnectAttempt = 20;
  const delay = (runtime as any).computeReconnectDelay();
  assert.equal(delay, 300_000);
});

test("signal failures are deduplicated in logs", async () => {
  const { PodRuntime } = await import("./podRuntime.js");
  const runtime = new (PodRuntime as any)(
    { podId: "p2", podDir: "/tmp/p2", manifest: { name: "p2", systemPrompt: "", ownerPublicKey: "", signature: "", raw: {} }, signalUrl: "ws://127.0.0.1:1", model: "gemma4:e4b" },
    { ollamaUrl: "http://localhost:11434", emitEvent: () => {}, conversationStore: () => ({ get: () => undefined, set: () => {} }) },
  );
  const logs: string[] = [];
  const origWarn = console.warn;
  console.warn = (...a: unknown[]) => logs.push(a.join(" "));
  try {
    (runtime as any).markSignalDown(new Error("connect refused"));
    (runtime as any).markSignalDown(new Error("connect refused"));
    (runtime as any).markSignalDown(new Error("connect refused"));
    assert.equal(logs.filter(l => l.includes("signal unreachable")).length, 1);
  } finally {
    console.warn = origWarn;
  }
});
