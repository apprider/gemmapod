#!/usr/bin/env node
// gemmapod-origin: owner-side daemon (transitional shim).
//
// Per-pod runtime work — signaling WSS, WebRTC peers, DARTC frame routing,
// Ollama chat proxy — lives in PodRuntime (see ./podRuntime.ts). This file
// constructs one PodRuntime, wires its event stream into the legacy
// dashboard, and keeps the interactive bootstrap flow for the
// `gemmapod-origin` bin. Phase A7 will turn this into a Supervisor that
// registers one pod; for now we keep the single-pod surface area stable.

import enquirer from "enquirer";
import { ConversationStore } from "./conversationStore.js";
import { EventBus } from "./eventBus.js";
import { PodRuntime, type SignedPodManifest } from "./podRuntime.js";
import { createDashboardServer, pushEvent, type DashboardState } from "./dashboard/server.js";
import type { SupervisorAdapter } from "./supervisorAdapter.js";
import type { ChatEvent, EventEnvelope } from "./events.js";

const CONVERSATION_TTL_MS = 24 * 60 * 60 * 1000;

export interface DaemonConfig {
  podId: string;
  signalUrl: string;
  ollamaUrl: string;
  model: string;
  ownerPubkey?: string;
  contactJson?: string;
  dbPath?: string;
  /** Directory containing the pod.toml being served */
  runningPodDir?: string;
}

export async function startDaemon(config: DaemonConfig): Promise<string | undefined> {
  if (config.ownerPubkey) process.env.OWNER_PUBKEY = config.ownerPubkey;
  if (config.contactJson) process.env.GEMMAPOD_CONTACT_JSON = config.contactJson;

  const conversations = new ConversationStore(config.dbPath);

  const dashboardState: DashboardState = {
    podId: config.podId,
    model: config.model,
    ollamaUrl: config.ollamaUrl,
    signalUrl: config.signalUrl,
    conversations,
    activePeerCount: 0,
    totalMessages: 0,
    status: "idle",
    runningPodDir: config.runningPodDir,
  };

  // EventBus is the single source of truth in the new architecture. The
  // bridge below forwards everything the PodRuntime emits to the legacy
  // dashboard SSE feed so the existing index.html keeps working until the
  // dashboard is rewritten against /api/v1/events in a later phase.
  const bus = new EventBus();

  // Minimal manifest stub — real signed manifest loading lands in Phase A3.5
  // (PodRegistry pod.toml parsing). For now the runtime only needs podId/model
  // at construction time; the visitor's signed manifest still arrives over
  // the DARTC hello frame and is verified by buildToolRuntime() at chat time.
  const manifest: SignedPodManifest = {
    name: config.podId,
    systemPrompt: "",
    model: config.model,
    ownerPublicKey: config.ownerPubkey ?? "",
    signature: "",
    raw: {},
  };

  const adapter: SupervisorAdapter = {
    ollamaUrl: config.ollamaUrl,
    emitEvent: (env) => bus.publish(env),
    conversationStore: () => conversations,
  };

  const runtime = new PodRuntime(
    {
      podId: config.podId,
      podDir: config.runningPodDir ?? process.cwd(),
      manifest,
      signalUrl: config.signalUrl,
      model: config.model,
    },
    adapter,
  );

  // Bridge runtime events back to the legacy dashboard surface. The
  // dashboard still expects pushEvent() and DashboardState mutations.
  bridgeEventsToDashboard(bus, dashboardState, runtime);

  // Start dashboard server
  const dashboard = createDashboardServer(dashboardState);
  const dashboardPort = await dashboard.start();
  const dashboardUrl = `http://localhost:${dashboardPort}`;

  console.log(`[origin] proxying to Ollama at ${config.ollamaUrl} using model ${config.model}`);
  await runtime.start();

  setInterval(() => {
    runtime.reapDeadPeers();
    conversations.pruneOlderThan(Date.now() - CONVERSATION_TTL_MS);
    dashboardState.activePeerCount = runtime.activePeerCount;
    dashboardState.totalMessages = runtime.totalMessages;
  }, 30_000);

  return dashboardUrl;
}

function bridgeEventsToDashboard(
  bus: EventBus,
  dashboardState: DashboardState,
  runtime: PodRuntime,
): void {
  const iter = bus.subscribe({ scope: "all" });
  (async () => {
    for await (const env of iter as AsyncIterable<EventEnvelope>) {
      try {
        if (env.scope === "conversation") {
          const chat = env.event;
          // Forward to legacy SSE feed (dashboard/server pushEvent + EventStore).
          pushEvent(toLegacyChatEvent(chat));
          if (chat.type === "user") dashboardState.status = "running";
          if (chat.type === "assistant") dashboardState.status = "idle";
          if (chat.type === "error") {
            dashboardState.status = "error";
            if (typeof chat.content === "string") dashboardState.lastError = chat.content;
          }
        } else if (env.scope === "pod") {
          const ev = env.event;
          if (ev.type === "peer_joined") {
            pushEvent({
              id: ev.id,
              type: "system",
              content: ev.message,
              timestamp: ev.timestamp,
              metadata: ev.metadata,
            });
          } else if (ev.type === "pod_error") {
            dashboardState.status = "error";
            dashboardState.lastError = ev.message;
          }
        }
        // supervisor scope: not produced by single-pod daemon shim.
        // activePeerCount synced per-event; totalMessages synced by the 30s interval.
        dashboardState.activePeerCount = runtime.activePeerCount;
      } catch (e) {
        console.warn(`[origin] dashboard bridge error:`, (e as Error).message);
      }
    }
  })().catch((e) => {
    console.warn(`[origin] dashboard bridge subscription closed:`, (e as Error).message);
  });
}

function toLegacyChatEvent(ev: ChatEvent): {
  id: string;
  type: "user" | "assistant" | "tool_call" | "tool_result" | "error" | "system";
  content: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
} {
  // Legacy ChatEvent (dashboard/server.ts) requires string content and a
  // narrower type set. Coerce defensively — the runtime emits structured
  // payloads, but the dashboard only renders text.
  const type = ev.type === "ui_event" ? "system" : ev.type;
  const content =
    typeof ev.content === "string" ? ev.content : JSON.stringify(ev.content);
  return { id: ev.id, type, content, timestamp: ev.timestamp, metadata: ev.metadata };
}

async function bootstrapInteractive(): Promise<void> {
  const ollamaUrl = process.env.OLLAMA_URL ?? "http://localhost:11434";
  const signalUrl = process.env.SIGNAL_URL ?? "wss://signal.gemmapod.com/signal";
  console.log(`[origin] checking Ollama at ${ollamaUrl}...`);
  try {
    const res = await fetch(`${ollamaUrl}/api/tags`);
    const data = await res.json() as { models: Array<{ name: string }> };
    const models = data.models.map(m => m.name);
    if (models.length === 0) {
      console.warn("[origin] no models found in Ollama. Please run 'ollama pull gemma4:e4b' first.");
      process.exit(1);
    }
    const modelPrompt = new (enquirer as any).Select({
      name: 'model',
      message: 'Select an Ollama model to serve:',
      choices: models
    });
    const model = await modelPrompt.run() as string;
    console.log(`[origin] selected model: ${model}`);
    let podId = process.env.POD_ID ?? "";
    if (!podId) {
      const input = new (enquirer as any).Input({
        message: 'Enter Pod ID to register (e.g. raj-card):',
        initial: 'raj-card'
      });
      podId = await input.run() as string;
    }
    console.log(`[origin] using Pod ID: ${podId}`);
    await startDaemon({ podId, signalUrl, ollamaUrl, model });
  } catch (e) {
    console.error(`[origin] failed to reach Ollama:`, e);
    process.exit(1);
  }
}

// Run interactively when executed as main script (preserves gemmapod-origin bin behavior)
const _isMain = process.argv[1]?.endsWith("/daemon.js") || process.argv[1]?.endsWith("/daemon.ts");
if (_isMain) {
  bootstrapInteractive().catch((e) => { console.error("[origin]", e); process.exit(1); });
}
