import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { createRequire } from "node:module";
import { EventBus } from "./eventBus.js";
import { PodRegistry } from "./podRegistry.js";
import { ConversationStore } from "./conversationStore.js";
import { StateStore } from "./stateStore.js";
import { acquireDiscovery, releaseDiscovery, DEFAULT_DISCOVERY_PATH } from "./discovery.js";
import { startHttpServer, type RunningServer } from "./httpServer.js";
import type { HostAdapter } from "./hostAdapter.js";
import type { EventEnvelope } from "./events.js";
import type { PodRuntimeConfig } from "./podRuntime.js";

const require = createRequire(import.meta.url);
const { version: ORIGIN_VERSION } = require("../package.json") as { version: string };

export interface HostConfig {
  ollamaUrl?: string;
  apiKey?: string;
  uiDir?: string;
  headless?: boolean;
  discoveryPath?: string;
  /** Explicit port (no fallback). If unset, default 57447..57456 range. */
  port?: number;
  /** Override port candidate list. Wins over `port`. Mostly used by tests. */
  portCandidates?: number[];
}

export class Host {
  readonly bus = new EventBus();
  readonly conversations = new ConversationStore();
  readonly state = new StateStore();
  readonly registry: PodRegistry;
  private server: RunningServer | null = null;
  private readonly discoveryPath: string;
  private readonly cfg: Required<Pick<HostConfig, "ollamaUrl" | "headless">> & HostConfig;

  constructor(cfg: HostConfig = {}) {
    this.cfg = {
      ollamaUrl: cfg.ollamaUrl ?? process.env.GEMMAPOD_PROVIDER_URL ?? process.env.OLLAMA_URL ?? "http://localhost:11434",
      headless: cfg.headless ?? false,
      apiKey: cfg.apiKey ?? process.env.GEMMAPOD_API_KEY,
      uiDir: cfg.uiDir,
      discoveryPath: cfg.discoveryPath ?? DEFAULT_DISCOVERY_PATH,
      port: cfg.port,
      portCandidates: cfg.portCandidates,
    };
    this.discoveryPath = this.cfg.discoveryPath!;
    const adapter: HostAdapter = {
      ollamaUrl: this.cfg.ollamaUrl,
      apiKey: this.cfg.apiKey,
      emitEvent: (env: EventEnvelope) => this.bus.publish(env),
      conversationStore: () => this.conversations,
    };
    this.registry = new PodRegistry(adapter, this.state);
  }

  async start(): Promise<void> {
    // Generate token first so we only boot the HTTP server once.
    const token = randomBytes(32).toString("hex");
    const startedAt = Date.now();
    const portCandidates =
      this.cfg.portCandidates ??
      (this.cfg.port !== undefined ? [this.cfg.port] : undefined);
    this.server = await startHttpServer({
      token,
      version: ORIGIN_VERSION,
      startedAt,
      pid: process.pid,
      registry: this.registry,
      bus: this.bus,
      conversations: this.conversations,
      ollamaUrl: this.cfg.ollamaUrl,
      uiDir: this.cfg.uiDir,
      headless: this.cfg.headless,
      portCandidates,
    });
    acquireDiscovery({
      path: this.discoveryPath,
      pid: process.pid,
      port: this.server.port,
      token,
      version: ORIGIN_VERSION,
    });
    this.bus.publish({
      scope: "host",
      event: {
        id: `${Date.now()}`,
        type: "supervisor_ready",
        message: `host ready at http://localhost:${this.server.port}`,
        timestamp: Date.now(),
      },
    });

    // Register signal/error handlers inside start() — not at module scope —
    // so test harnesses creating multiple Hosts don't pollute the
    // process with duplicates.
    process.on("uncaughtException", (e) => console.error("[host] uncaught:", e));
    process.on("unhandledRejection", (e) => console.error("[host] unhandled rejection:", e));
    const { createShutdownController } = await import("./shutdownController.js");
    const controller = createShutdownController({
      drainTimeoutMs: 3000,
      onGraceful: async () => {
        await this.shutdown();
      },
      onForce: () => process.exit(130),
    });
    const handler = (): void => {
      void controller.trigger("signal").then(() => process.exit(0));
    };
    process.on("SIGINT", handler);
    process.on("SIGTERM", handler);
  }

  port(): number {
    if (!this.server) throw new Error("host not started");
    return this.server.port;
  }

  async addPodFromDir(dir: string, overrides?: { model?: string }): Promise<string> {
    const config = await loadPodConfigFromDir(dir);
    if (overrides?.model) {
      config.model = overrides.model;
      config.manifest.model = overrides.model;
    }
    await this.registry.add(config);
    return config.podId;
  }

  async resumeFromStateFile(): Promise<string[]> {
    const snapshot = this.state.read();
    const added: string[] = [];
    for (const p of snapshot.pods) {
      try {
        await this.addPodFromDir(p.podDir);
        added.push(p.podId);
      } catch (e) {
        console.warn(`[host] resume failed for ${p.podId}: ${(e as Error).message}`);
      }
    }
    return added;
  }

  async shutdown(): Promise<void> {
    this.bus.publish({
      scope: "host",
      event: { id: `${Date.now()}`, type: "supervisor_stopping", message: "shutdown", timestamp: Date.now() },
    });
    await this.registry.shutdown();
    if (this.server) await this.server.close();
    this.bus.close();
    releaseDiscovery(this.discoveryPath);
  }
}

// NOTE: duplicated in httpServer.ts. Moving to a shared module is out of
// scope for Phase A7 — see plan A8+.
async function loadPodConfigFromDir(dir: string): Promise<PodRuntimeConfig> {
  const tomlText = await readFile(path.join(dir, "pod.toml"), "utf8");
  const raw = parseToml(tomlText) as {
    name?: string;
    id?: string;
    model?: string;
    system_prompt?: string;
    llm?: { provider?: string; provider_url?: string; model?: string };
    transport?: {
      dartc?: { signal_url?: string; pod_id?: string };
      /** @deprecated legacy key; read as fallback so old pod.tomls still load. */
      webrtc?: { signal_url?: string; pod_id?: string };
    };
  };
  const dartcCfg = raw.transport?.dartc ?? raw.transport?.webrtc;
  const podId = dartcCfg?.pod_id ?? raw.id ?? path.basename(dir);
  // Prefer [llm].model > top-level model > default
  const model = raw.llm?.model ?? raw.model ?? "gemma4:e4b";
  return {
    podId,
    podDir: path.resolve(dir),
    manifest: {
      name: raw.name ?? podId,
      systemPrompt: raw.system_prompt ?? "",
      model,
      ownerPublicKey: "",
      signature: "",
      raw: raw as Record<string, unknown>,
    },
    signalUrl: dartcCfg?.signal_url ?? "https://signal.gemmapod.com/signal",
    model,
  };
}
