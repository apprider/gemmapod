import type { SupervisorAdapter } from "./supervisorAdapter.js";
import type { ChatEvent, PodLifecycleEvent } from "./events.js";

let counter = 0;
function nextId(): string {
  return `${Date.now()}-${counter++}`;
}

export interface SignedPodManifest {
  name: string;
  systemPrompt: string;
  model?: string;
  ownerPublicKey: string;
  signature: string;
  raw: Record<string, unknown>;
}

export interface PodRuntimeConfig {
  podId: string;
  podDir: string;
  manifest: SignedPodManifest;
  signalUrl: string;
  model: string;
}

export type PodStatus = "starting" | "running" | "error" | "stopped";

export interface PeerSession {
  peerId: string;
  connectedAt: number;
  lastSeenAt: number;
}

export class PodRuntime {
  readonly podId: string;
  readonly podDir: string;
  private readonly adapter: SupervisorAdapter;
  private readonly config: PodRuntimeConfig;
  private _status: PodStatus = "stopped";
  private _peers = new Map<string, PeerSession>();
  private _lastError: string | undefined;

  constructor(config: PodRuntimeConfig, adapter: SupervisorAdapter) {
    this.podId = config.podId;
    this.podDir = config.podDir;
    this.config = config;
    this.adapter = adapter;
  }

  get status(): PodStatus { return this._status; }
  get lastError(): string | undefined { return this._lastError; }
  get peers(): readonly PeerSession[] { return Array.from(this._peers.values()); }
  get model(): string { return this.config.model; }
  get signalUrl(): string { return this.config.signalUrl; }
  get manifest(): SignedPodManifest { return this.config.manifest; }

  emitPodEvent(event: PodLifecycleEvent): void {
    this.adapter.emitEvent({ scope: "pod", podId: this.podId, event });
  }

  emitConversationEvent(peerId: string, event: ChatEvent): void {
    this.adapter.emitEvent({ scope: "conversation", podId: this.podId, peerId, event });
  }

  async start(): Promise<void> {
    if (this._status === "starting" || this._status === "running") return;
    this._status = "starting";
    this.emitPodEvent({
      id: nextId(),
      type: "pod_starting",
      message: `starting pod ${this.podId}`,
      timestamp: Date.now(),
    });
    // Real signaling/WebRTC wiring lands in Task A3.4.
    this._status = "running";
    this.emitPodEvent({
      id: nextId(),
      type: "pod_running",
      message: `pod ${this.podId} running`,
      timestamp: Date.now(),
    });
  }

  async stop(): Promise<void> {
    if (this._status === "stopped") return;
    this._status = "stopped";
    this._peers.clear();
    this.emitPodEvent({
      id: nextId(),
      type: "pod_stopped",
      message: `pod ${this.podId} stopped`,
      timestamp: Date.now(),
    });
  }
}
