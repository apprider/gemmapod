// gemmapod-origin: per-pod runtime.
//
// Owns one pod's signaling WSS, its WebRTC PeerConnections, and the chat
// proxy to Ollama. The host instantiates one PodRuntime per pod; the
// runtime is the only thing that knows its own podId. All events leave the
// runtime through emitPodEvent / emitConversationEvent which stamp the
// bound podId — runtimes cannot publish events tagged with a sibling's id.
//
// Spec §4.3 (PodRuntime responsibilities) and §10 (error boundaries).

import {
  agentCardFromManifest,
  createEnvelope,
  createUiEventEnvelope,
  parseEnvelope,
  signEnvelope,
  verifyEnvelope,
  type A2ADiscoveryPayload,
  type A2AAgentCard,
  type DartcEnvelope,
  type DartcHelloPayload,
  type DartcMetadata,
  type DartcUiEvent,
  type GemmaPodChatDelta,
  type GemmaPodChatDone,
  type GemmaPodChatRequest,
} from "@gemmapod/dartc";
import WebSocket from "ws";
import { RTCPeerConnection } from "node-datachannel/polyfill";
import { createRequire } from "node:module";
import { streamText, stepCountIs } from "ai";
import { buildToolRuntime, type PodEventsConfig, type VerifiedPodManifest } from "./toolRuntime.js";
import { createLanguageModel, buildAgentTools, buildSystemPrompt } from "./llm/index.js";
import { buildCompanionTools } from "./llm/tools/index.js";
import type { HostAdapter } from "./hostAdapter.js";
import type { ChatEvent, PodLifecycleEvent } from "./events.js";

let counter = 0;
function nextId(): string {
  return `${Date.now()}-${counter++}`;
}

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:global.stun.twilio.com:3478" },
];
const MAX_CONVERSATION_MESSAGES = 80;

const SIGNAL_RECONNECT_INITIAL_MS = 500;
const SIGNAL_RECONNECT_CAP_MS = 300_000; // 5 minutes

const _require = createRequire(import.meta.url);

type SignalMsg =
  | { t: "register"; podId: string; ownerToken?: string }
  | { t: "registered"; podId: string }
  | { t: "offer"; sessionId: string; sdp: string }
  | { t: "answer"; sessionId: string; sdp: string }
  | { t: "candidate"; sessionId: string; candidate: RTCIceCandidateInit }
  | { t: "error"; sessionId?: string; message: string };

function toWsUrl(url: string): string {
  return url.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://");
}

type GemmaPodCoreModule = {
  GemmaPodCore: {
    generateKey(): { publicKey: string; secretKey: string };
    signBytes(payload: Uint8Array, secretKey: Uint8Array): Uint8Array;
    verifyBytes(payload: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean;
  };
};

interface SessionKey {
  publicKey: string;
  secretKey: Uint8Array;
}

interface DartcPeerSession {
  originKey: SessionKey;
  visitorPublicKey?: string;
  conversationId?: string;
  signedManifestB64?: string;
  manifest?: VerifiedPodManifest;
  peerAgentCard?: A2AAgentCard;
  sendDartc<TPayload>(topic: string, payload?: TPayload, dartc?: DartcMetadata): Promise<void>;
  sendUiEvent(event: DartcUiEvent, dartc?: DartcMetadata): Promise<void>;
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

export type PodStatus = "starting" | "running" | "error" | "stopped" | "paused";

export interface PeerSession {
  peerId: string;
  connectedAt: number;
  lastSeenAt: number;
}

export class PodRuntime {
  readonly podId: string;
  readonly podDir: string;
  private readonly adapter: HostAdapter;
  private readonly config: PodRuntimeConfig;
  private _status: PodStatus = "stopped";
  private _peers = new Map<string, PeerSession>();
  private _lastError: string | undefined;
  private _totalMessages = 0;
  private _signalState: "connecting" | "open" | "down" = "connecting";
  private _signalDownLoggedAt: number | null = null;
  private _signalLastError: string | undefined;

  // Runtime state (only valid between start() and stop()).
  private ws: WebSocket | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private activePeers = new Map<string, RTCPeerConnection>();
  private pendingCandidatesBySession = new Map<string, RTCIceCandidateInit[]>();
  private coreModule: GemmaPodCoreModule | null = null;
  private inflightChats = new Set<AbortController>();
  private stopping = false;

  constructor(config: PodRuntimeConfig, adapter: HostAdapter) {
    this.podId = config.podId;
    this.podDir = config.podDir;
    this.config = config;
    this.adapter = adapter;
    // Expose pod directory to tools that read sidecar files (e.g. contacts.json)
    process.env.GEMMAPOD_POD_DIR = config.podDir;
  }

  get status(): PodStatus { return this._status; }
  get lastError(): string | undefined { return this._lastError; }
  get peers(): readonly PeerSession[] { return Array.from(this._peers.values()); }
  get model(): string { return this.config.model; }
  get signalUrl(): string { return this.config.signalUrl; }
  get manifest(): SignedPodManifest { return this.config.manifest; }
  get totalMessages(): number { return this._totalMessages; }
  get activePeerCount(): number { return this.activePeers.size; }
  get signalState(): "connecting" | "open" | "down" { return this._signalState; }
  get signalLastError(): string | undefined { return this._signalLastError; }

  emitPodEvent(event: PodLifecycleEvent): void {
    this.adapter.emitEvent({ scope: "pod", podId: this.podId, event });
  }

  emitConversationEvent(peerId: string, event: ChatEvent): void {
    this.adapter.emitEvent({ scope: "conversation", podId: this.podId, peerId, event });
  }

  private recordError(e: unknown, context: string, fatal: boolean): void {
    const message = e instanceof Error ? e.message : String(e);
    if (fatal) {
      this._status = "error";
      this._lastError = message;
    }
    this.emitPodEvent({
      id: nextId(),
      type: "pod_error",
      message: `${context}: ${message}`,
      timestamp: Date.now(),
      metadata: { context, error: message, fatal },
    });
  }

  private clearLastError(): void {
    if (this._lastError) {
      this._lastError = undefined;
      // Don't flip status back from "stopped" or anything other than "error"
      if (this._status === "error") this._status = "running";
    }
  }

  async start(): Promise<void> {
    if (this._status === "starting" || this._status === "running") return;
    this._status = "starting";
    this.stopping = false;
    this.emitPodEvent({
      id: nextId(),
      type: "pod_starting",
      message: `starting pod ${this.podId}`,
      timestamp: Date.now(),
    });
    // connectSignal is fire-and-forget. Real errors arrive via lifecycle events.
    this.connectSignal();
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
    this.stopping = true;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Abort in-flight Ollama requests.
    for (const ctrl of this.inflightChats) {
      try { ctrl.abort(); } catch { /* ignore */ }
    }
    this.inflightChats.clear();

    // Tear down peer connections.
    for (const [sid, pc] of this.activePeers) {
      try { pc.close(); } catch { /* ignore */ }
      this.emitPodEvent({
        id: nextId(),
        type: "peer_left",
        message: `peer ${sid.slice(0, 8)} disconnected`,
        timestamp: Date.now(),
        metadata: { sessionId: sid },
      });
    }
    this.activePeers.clear();
    this.pendingCandidatesBySession.clear();

    // Close signaling WSS.
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
      this.emitPodEvent({
        id: nextId(),
        type: "signal_disconnected",
        message: `signaling closed for pod ${this.podId}`,
        timestamp: Date.now(),
      });
    }

    this._status = "stopped";
    this._peers.clear();
    this.emitPodEvent({
      id: nextId(),
      type: "pod_stopped",
      message: `pod ${this.podId} stopped`,
      timestamp: Date.now(),
    });
  }

  async pause(): Promise<void> {
    if (this._status !== "running") return;
    this.stopping = true;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Abort in-flight Ollama requests.
    for (const ctrl of this.inflightChats) {
      try { ctrl.abort(); } catch { /* ignore */ }
    }
    this.inflightChats.clear();

    // Tear down peer connections.
    for (const [sid, pc] of this.activePeers) {
      try { pc.close(); } catch { /* ignore */ }
      this.emitPodEvent({
        id: nextId(),
        type: "peer_left",
        message: `peer ${sid.slice(0, 8)} disconnected`,
        timestamp: Date.now(),
        metadata: { sessionId: sid },
      });
    }
    this.activePeers.clear();
    this.pendingCandidatesBySession.clear();

    // Close signaling WSS.
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
      this.emitPodEvent({
        id: nextId(),
        type: "signal_disconnected",
        message: `signaling closed for pod ${this.podId}`,
        timestamp: Date.now(),
      });
    }

    this._status = "paused";
    this._peers.clear();
    this.emitPodEvent({
      id: nextId(),
      type: "pod_paused",
      message: `pod ${this.podId} paused`,
      timestamp: Date.now(),
    });
  }

  async resume(): Promise<void> {
    if (this._status !== "paused") return;
    // start() handles the status transitions and signaling reconnect
    this.stopping = false;
    await this.start();
  }

  // ── signaling ───────────────────────────────────────────────────────────

  private connectSignal(): void {
    this.markSignalConnecting();

    const signalUrlObj = new URL(this.config.signalUrl);
    const secure = signalUrlObj.protocol === "wss:" || signalUrlObj.protocol === "https:";
    const origin = `${secure ? "https" : "http"}://${signalUrlObj.host}`;

    const ws = new WebSocket(toWsUrl(this.config.signalUrl), {
      headers: {
        origin,
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
    });
    this.ws = ws;

    ws.on("open", () => {
      this.reconnectAttempt = 0;
      try {
        ws.send(JSON.stringify({ t: "register", podId: this.podId } satisfies SignalMsg));
        this.emitPodEvent({
          id: nextId(),
          type: "signal_connected",
          message: `signaling connected for pod ${this.podId}`,
          timestamp: Date.now(),
        });
        this.clearLastError();
        this.markSignalUp();
      } catch (e) {
        this.recordError(e, "signal register", true);
      }
    });

    ws.on("message", async (raw) => {
      try {
        await this.handleSignalMessage(raw.toString());
      } catch (e) {
        this.recordError(e, "signal message", false);
      }
    });

    ws.on("close", (code) => {
      const wasOpen = this.ws === ws;
      this.markSignalDown(`closed (${code})`);
      if (wasOpen) {
        this.ws = null;
        this.emitPodEvent({
          id: nextId(),
          type: "signal_disconnected",
          message: `signaling closed (${code}) for pod ${this.podId}`,
          timestamp: Date.now(),
          metadata: { code },
        });
        if (!this.stopping) this.scheduleReconnect();
      }
    });

    ws.on("error", (e) => {
      this.markSignalDown(e);
    });
  }

  private async handleSignalMessage(raw: string): Promise<void> {
    let msg: SignalMsg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.t === "registered") {
      console.log(`[host] registered for pod ${msg.podId}`);
      return;
    }
    if (msg.t === "offer") {
      console.log(`[host] offer session=${msg.sessionId} (${msg.sdp.length} bytes)`);
      try {
        const { sdp } = await this.acceptPeer(msg.sessionId, msg.sdp);
        this.ws?.send(JSON.stringify({ t: "answer", sessionId: msg.sessionId, sdp } satisfies SignalMsg));
      } catch (e) {
        const failedPc = this.activePeers.get(msg.sessionId);
        try { failedPc?.close(); } catch { /* ignore */ }
        this.activePeers.delete(msg.sessionId);
        this.pendingCandidatesBySession.delete(msg.sessionId);
        this.ws?.send(
          JSON.stringify({
            t: "error",
            sessionId: msg.sessionId,
            message: (e as Error).message,
          } satisfies SignalMsg),
        );
        this.recordError(e, `peer accept session=${msg.sessionId}`, false);
      }
      return;
    }
    if (msg.t === "candidate") {
      const pc = this.activePeers.get(msg.sessionId);
      if (!pc || !pc.remoteDescription) {
        const queued = this.pendingCandidatesBySession.get(msg.sessionId) ?? [];
        queued.push(msg.candidate);
        this.pendingCandidatesBySession.set(msg.sessionId, queued);
        return;
      }
      pc.addIceCandidate(msg.candidate).catch((e) => {
        console.warn(`[host] failed to add ICE candidate session=${msg.sessionId}:`, e);
      });
      return;
    }
    if (msg.t === "error") {
      console.warn(`[host] cloud error: ${msg.message}`);
    }
  }

  private computeReconnectDelay(): number {
    const exponent = Math.min(this.reconnectAttempt, 12);
    return Math.min(SIGNAL_RECONNECT_CAP_MS, SIGNAL_RECONNECT_INITIAL_MS * 2 ** exponent);
  }

  private scheduleReconnect(): void {
    if (this.stopping) return;
    this.reconnectAttempt++;
    const wait = this.computeReconnectDelay();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopping) {
        try {
          this.connectSignal();
        } catch (e) {
          this.recordError(e, "reconnect", true);
        }
      }
    }, wait);
  }

  private markSignalDown(reason: Error | string): void {
    const msg = reason instanceof Error ? reason.message : reason;
    this._signalState = "down";
    this._signalLastError = msg;
    if (this._signalDownLoggedAt === null) {
      this._signalDownLoggedAt = Date.now();
      console.warn(`[host] signal unreachable: ${this.config.signalUrl} — ${msg}. Will retry quietly.`);
    }
  }

  private markSignalUp(): void {
    this._signalState = "open";
    if (this._signalDownLoggedAt !== null) {
      console.log(`[host] signal reconnected after ${Math.round((Date.now() - this._signalDownLoggedAt) / 1000)}s`);
      this._signalDownLoggedAt = null;
    }
    this._signalLastError = undefined;
  }

  private markSignalConnecting(): void {
    this._signalState = "connecting";
  }

  // ── peer + WebRTC ───────────────────────────────────────────────────────

  private async acceptPeer(sessionId: string, offerSdp: string): Promise<{ sdp: string; pc: RTCPeerConnection }> {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.activePeers.set(sessionId, pc);

    pc.addEventListener("icecandidate", (ev) => {
      try {
        const candidate = (ev as RTCPeerConnectionIceEvent).candidate;
        if (!candidate) return;
        const json = typeof candidate.toJSON === "function" ? candidate.toJSON() : candidate;
        this.ws?.send(JSON.stringify({ t: "candidate", sessionId, candidate: json } satisfies SignalMsg));
      } catch (e) {
        this.recordError(e, `icecandidate session=${sessionId}`, false);
      }
    });

    pc.addEventListener("datachannel", (ev) => {
      try {
        const dc = (ev as RTCDataChannelEvent).channel;
        console.log(`[host] data channel created: ${dc.label} (${dc.readyState})`);
        const session = this.createDartcPeerSession(dc);
        const announcePeer = () => {
          this._peers.set(sessionId, {
            peerId: sessionId,
            connectedAt: Date.now(),
            lastSeenAt: Date.now(),
          });
          this.emitPodEvent({
            id: nextId(),
            type: "peer_joined",
            message: `peer connected: ${sessionId.slice(0, 8)}...`,
            timestamp: Date.now(),
            metadata: { sessionId, podId: this.podId },
          });
        };
        const sendHello = () => {
          console.log(`[host] data channel open: ${dc.label}`);
          session.sendDartc<DartcHelloPayload>("dartc.hello", {
            role: "origin",
            pod_id: this.podId,
            agent_id: `origin:${session.originKey.publicKey}`,
            protocol_versions: { dartc: "0.2", a2a: "0.2.2" },
            supported_topics: ["dartc.*", "gemmapod.chat.*", "gemmapod.ui.event", "a2a.discovery"],
          }, { requires_ack: true }).catch((e) => {
            console.error("[host] failed to send DARTC hello:", e);
          });
        };
        if (dc.readyState === "open") {
          sendHello();
          announcePeer();
        } else {
          dc.addEventListener("open", () => {
            sendHello();
            announcePeer();
          }, { once: true });
        }

        dc.addEventListener("close", () => {
          this._peers.delete(sessionId);
          this.emitPodEvent({
            id: nextId(),
            type: "peer_left",
            message: `peer disconnected: ${sessionId.slice(0, 8)}...`,
            timestamp: Date.now(),
            metadata: { sessionId },
          });
        });

        dc.addEventListener("error", (errEv) => {
          this.recordError((errEv as any)?.error ?? new Error("data channel error"), `dc error session=${sessionId}`, false);
        });

        dc.addEventListener("message", async (msgEv) => {
          try {
            await this.handleDartcFrame(session, (msgEv as MessageEvent).data as string);
          } catch (e) {
            this.recordError(e, `dartc frame session=${sessionId}`, false);
          }
        });
      } catch (e) {
        this.recordError(e, `datachannel session=${sessionId}`, false);
      }
    });

    await pc.setRemoteDescription({ sdp: offerSdp, type: "offer" });
    const queued = this.pendingCandidatesBySession.get(sessionId);
    if (queued) {
      this.pendingCandidatesBySession.delete(sessionId);
      await Promise.all(queued.map((candidate) => pc.addIceCandidate(candidate)));
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    return { sdp: pc.localDescription!.sdp, pc };
  }

  private createDartcPeerSession(dc: RTCDataChannel): DartcPeerSession {
    const key = this.generateSessionKey();
    const session: DartcPeerSession = {
      originKey: key,
      sendDartc: async <TPayload>(topic: string, payload?: TPayload, dartc?: DartcMetadata) => {
        if (dc.readyState !== "open") return;
        const envelope = createEnvelope<TPayload>({
          from: `origin:${key.publicKey}`,
          to: session.visitorPublicKey ? `visitor:${session.visitorPublicKey}` : "*",
          topic,
          dartc,
          payload,
        });
        const signed = await signEnvelope(envelope, (bytes) =>
          bytesToB64(this.loadCore().GemmaPodCore.signBytes(bytes, key.secretKey)),
        );
        dc.send(JSON.stringify(signed));
      },
      sendUiEvent: async (event: DartcUiEvent, dartc?: DartcMetadata) => {
        if (dc.readyState !== "open") return;
        const envelope = createUiEventEnvelope({
          from: `origin:${key.publicKey}`,
          to: session.visitorPublicKey ? `visitor:${session.visitorPublicKey}` : "*",
          event,
          dartc,
        });
        const signed = await signEnvelope(envelope, (bytes) =>
          bytesToB64(this.loadCore().GemmaPodCore.signBytes(bytes, key.secretKey)),
        );
        dc.send(JSON.stringify(signed));
      },
    };
    return session;
  }

  private async handleDartcFrame(session: DartcPeerSession, raw: string): Promise<void> {
    let envelope: DartcEnvelope;
    try {
      envelope = parseEnvelope(raw);
    } catch (e) {
      console.warn("[host] rejected non-DARTC frame:", (e as Error).message);
      await session.sendDartc("dartc.error", {
        code: "invalid_frame",
        message: "invalid DARTC frame",
        fatal: true,
      });
      return;
    }

    const publicKey = session.visitorPublicKey ?? publicKeyFromAgent(envelope.from, envelope.payload);
    if (!publicKey || !(await this.verifyDartc(envelope, publicKey))) {
      console.warn("[host] rejected DARTC frame: invalid visitor signature");
      await session.sendDartc("dartc.error", {
        code: "bad_signature",
        message: "invalid DARTC signature",
        fatal: true,
      });
      return;
    }
    session.visitorPublicKey = publicKey;

    if (envelope.topic === "dartc.hello") {
      const payload = envelope.payload as DartcHelloPayload | undefined;
      session.conversationId = payload?.conversation_id;
      session.signedManifestB64 = payload?.signedManifestB64;
      if (session.conversationId) {
        console.log(`[host] attached DARTC peer to conversation ${session.conversationId}`);
      }
      if (payload?.pod_id && payload.pod_id !== this.podId) {
        await session.sendDartc("dartc.error", {
          code: "pod_mismatch",
          message: `expected pod ${this.podId}`,
          fatal: true,
        });
        return;
      }
      if (session.signedManifestB64) {
        try {
          session.manifest = buildToolRuntime(session.signedManifestB64, this.podId).manifest ?? undefined;
        } catch (e) {
          await session.sendDartc("dartc.error", {
            code: "manifest_rejected",
            message: (e as Error).message,
            fatal: true,
          });
          return;
        }
      }
      await session.sendDartc("dartc.ack", { ok: true }, { ack_for: envelope.msg_id });
      await session.sendDartc<A2ADiscoveryPayload>("a2a.discovery", {
        kind: "AgentCard",
        card: this.agentCardForSession(session),
      });
      return;
    }

    if (envelope.topic === "a2a.discovery") {
      const payload = envelope.payload as A2ADiscoveryPayload | undefined;
      if (payload?.kind === "AgentCard") {
        session.peerAgentCard = payload.card;
        console.log(`[host] received A2A Agent Card: ${payload.card.name}`);
      }
      return;
    }

    if (envelope.topic === "gemmapod.chat.request") {
      const payload = envelope.payload as GemmaPodChatRequest | undefined;
      if (!payload?.request_id || !Array.isArray(payload.messages)) {
        await session.sendDartc("dartc.error", {
          code: "bad_chat_request",
          message: "invalid chat request payload",
        });
        return;
      }
      payload.signedManifestB64 ??= session.signedManifestB64;
      console.log(`[host] DARTC chat request id=${payload.request_id}`);
      await this.routeChatToOllama(payload, session);
      return;
    }

    if (envelope.topic === "dartc.ack") return;

    await session.sendDartc("dartc.error", {
      code: "unsupported_topic",
      message: `unsupported DARTC topic: ${envelope.topic}`,
    });
  }

  // ── chat proxy ──────────────────────────────────────────────────────────

  /**
   * Ingest a chat message from the dashboard (HTTP → internal mock session).
   * Creates a local in-process DARTC session with no-op send functions so the
   * response flows entirely through emitConversationEvent → EventBus → dashboard SSE.
   */
  async ingestChatMessage(message: string, peerId: string = "dashboard"): Promise<void> {
    const key = this.generateSessionKey();
    const session: DartcPeerSession = {
      originKey: key,
      sendDartc: async () => {},  // no-op for dashboard chat
      sendUiEvent: async () => {}, // no-op for dashboard chat
    };
    const req: GemmaPodChatRequest = {
      request_id: `dashboard-${nextId()}`,
      messages: [{ role: "user", content: message }],
      conversation_id: peerId,
    };
    await this.routeChatToOllama(req, session);
  }

  private async routeChatToOllama(req: GemmaPodChatRequest, session: DartcPeerSession): Promise<void> {
    const toolRuntime = buildToolRuntime(req.signedManifestB64, this.podId);
    const modelToUse = this.config.model || toolRuntime.manifest?.model || "gemma4:e4b";
    const conversationId =
      req.conversation_id ?? session.conversationId ?? `session:${session.originKey.publicKey}`;
    const peerId = conversationId; // today's "conversationId" maps to spec's "peerId"
    const runId = req.request_id;
    const messageId = `${runId}:assistant`;
    const conversations = this.adapter.conversationStore();
    const remembered = conversations.get(this.podId, peerId)?.messages ?? [];
    const incomingMessages = req.messages.filter((m) => m.role !== "system");
    const conversationMessages =
      incomingMessages.length > 1 || remembered.length === 0
        ? incomingMessages
        : [...remembered, ...incomingMessages];

    const abortController = new AbortController();
    this.inflightChats.add(abortController);

    console.log(
      `[host] chat request using model: ${modelToUse} (${conversationMessages.length} messages, ${toolRuntime.tools.length} signed tools, conversation=${conversationId ?? "none"})`,
    );

    try {
      const prompt = latestUserPrompt(incomingMessages);
      this._totalMessages += incomingMessages.length;

      // Push user message to dashboard / event bus.
      const lastUserMsg = incomingMessages[incomingMessages.length - 1];
      if (lastUserMsg?.role === "user") {
        this.emitConversationEvent(peerId, {
          id: `user-${runId}`,
          type: "user",
          content: lastUserMsg.content,
          timestamp: Date.now(),
          metadata: { conversationId, runId },
        });
      }

      // ── UI: run started ──
      await session.sendUiEvent({
        type: "RUN_STARTED",
        threadId: conversationId,
        runId,
        input: { model: modelToUse, messages: incomingMessages },
      }, { stream: true });

      // Auto-emit manifest lifecycle events (on_run_started)
      const manifestEvents = toolRuntime.manifest?.events ?? podEventsFromRaw(this.config.manifest.raw);
      if (manifestEvents?.on_run_started) {
        for (const ev of manifestEvents.on_run_started) {
          await session.sendUiEvent({
            type: "CUSTOM",
            threadId: conversationId,
            runId,
            name: ev.name,
            value: ev.value,
          }, { stream: true });
        }
      }

      // Default companion event (backward compatible)
      await sendCompanionEvent(session, conversationId, runId, "companion.react", {
        mood: "thinking",
        stage: "center",
        expression: "thinking",
        text: prompt ? "I am shaping this into a quick view." : "I am checking with the owner origin.",
      });

      // Agent owns presentation generation via show_presentation tool.
      // Host no longer auto-emit fallback slides; the agent decides when and what to show.

      await session.sendUiEvent({
        type: "TEXT_MESSAGE_START",
        threadId: conversationId,
        runId,
        messageId,
        role: "assistant",
      }, { stream: true });

      // ── AI SDK-powered streaming ──
      const systemPrompt =
        toolRuntime.manifest?.system_prompt ||
        this.config.manifest.systemPrompt ||
        "You are a helpful assistant.";

      // Create a sendUiEvent wrapper bound to this session for the agent's UI event tools
      const sendUiEventForAgent = async (event: DartcUiEvent) => {
        await session.sendUiEvent(event, { stream: true });
      };

      const streamConfig = {
        systemPrompt,
        model: modelToUse,
        ollamaUrl: this.adapter.ollamaUrl,
        apiKey: this.adapter.apiKey,
        manifest: toolRuntime.manifest,
        toolRuntime,
        sendUiEvent: sendUiEventForAgent,
        uiTools: buildCompanionTools(sendUiEventForAgent),
      };

      const model = createLanguageModel(streamConfig.model, streamConfig.ollamaUrl, streamConfig.apiKey);
      const tools = buildAgentTools(streamConfig);
      const system = buildSystemPrompt(streamConfig);

      const aiMessages = conversationMessages.map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

      console.log(`[host] calling streamText() with ${aiMessages.length} messages, model=${modelToUse}`);
      const response = await streamText({
        model,
        system,
        messages: aiMessages,
        tools,
        stopWhen: stepCountIs(5),
        abortSignal: abortController.signal,
      });
      console.log(`[host] streamText() returned`);

      let assistantContent = "";
      let chunkCount = 0;
      // Accumulate reasoning content as a fallback if the model produces
      // reasoning but no text (common with reasoning-focused models).
      let reasoningContent = "";
      // Track whether fullStream was available; if so, textStream is redundant
      // and may hang if the model produced only tool calls (no text).
      let fullStreamConsumed = false;

      // ── Strategy 1: use fullStream (handles text, tool calls, and reasoning) ──
      if (response.fullStream) {
        fullStreamConsumed = true;
        console.log(`[host] using fullStream for reading`);
        const reader = response.fullStream.getReader();
        try {
          while (true) {
            if (abortController.signal.aborted) break;
            const { done, value } = await reader.read();
            if (done) break;

            if (value && typeof value === "object") {
              const chunk = value as any;

              if (chunk.type === "text-delta" && chunk.textDelta) {
                chunkCount++;
                assistantContent += chunk.textDelta;
                await streamDelta(session, conversationId, runId, messageId, chunk.textDelta, chunkCount);
              } else if (chunk.type === "reasoning-delta" && chunk.textDelta) {
                reasoningContent += chunk.textDelta;
              } else if (chunk.type === "tool-call") {
                console.log(`[host] tool call: ${chunk.toolName}`);
                this.emitConversationEvent(peerId, {
                  id: `tool-${chunk.toolCallId}`,
                  type: "tool_call",
                  content: `Calling tool: ${chunk.toolName}`,
                  timestamp: Date.now(),
                  metadata: { toolName: chunk.toolName, toolCallId: chunk.toolCallId, conversationId, runId },
                });
                await session.sendUiEvent({
                  type: "TOOL_CALL_START",
                  threadId: conversationId,
                  runId,
                  toolCallId: chunk.toolCallId,
                  toolCallName: chunk.toolName,
                  parentMessageId: messageId,
                }, { stream: true });
              } else if (chunk.type === "tool-result") {
                const resultStr = typeof chunk.result === "string" ? chunk.result : JSON.stringify(chunk.result);
                this.emitConversationEvent(peerId, {
                  id: `result-${chunk.toolCallId}`,
                  type: "tool_result",
                  content: resultStr,
                  timestamp: Date.now(),
                  metadata: { toolName: chunk.toolName, toolCallId: chunk.toolCallId, conversationId, runId },
                });
                await session.sendUiEvent({
                  type: "TOOL_CALL_RESULT",
                  threadId: conversationId,
                  runId,
                  messageId: `${runId}:tool:${chunk.toolCallId}`,
                  toolCallId: chunk.toolCallId,
                  role: "tool",
                  content: resultStr,
                }, { stream: true });
              }
            }
          }
        } finally {
          reader.releaseLock();
        }
      }

      // ── Strategy 2: fallback to textStream only if fullStream was not available at all.
      // If fullStream was present but produced no text (model only called tools),
      // textStream would also be empty/may hang, so skip it. ──
      if (chunkCount === 0 && !fullStreamConsumed && response.textStream) {
        console.log(`[host] fullStream unavailable, falling back to textStream`);
        const textReader = response.textStream.getReader();
        try {
          while (true) {
            if (abortController.signal.aborted) break;
            const { done, value } = await textReader.read();
            if (done) break;
            if (value) {
              chunkCount++;
              assistantContent += value;
              await streamDelta(session, conversationId, runId, messageId, value, chunkCount);
            }
          }
        } finally {
          textReader.releaseLock();
        }
      }

      // ── Strategy 3: fallback to response.text promise ──
      if (chunkCount === 0 && response.text) {
        console.log(`[host] streams empty, falling back to response.text promise`);
        try {
          const fullText = await response.text;
          if (fullText) {
            chunkCount = 1;
            assistantContent = fullText;
            await streamDelta(session, conversationId, runId, messageId, fullText, 1);
            console.log(`[host] response.text resolved to ${fullText.length} chars`);
          } else {
            console.warn(`[host] response.text resolved to empty string`);
          }
        } catch (e) {
          console.error(`[host] response.text rejected:`, e);
        }
      }

      console.log(`[host] chat done (chunks: ${chunkCount}, content length: ${assistantContent.length})`);

      // ── Strategy 4: fallback to reasoning content ──
      if (chunkCount === 0 && reasoningContent) {
        console.log(`[host] reasoning fallback: using ${reasoningContent.length} chars of reasoning as response`);
        chunkCount = 1;
        assistantContent = reasoningContent;
        await streamDelta(session, conversationId, runId, messageId, reasoningContent, 1);
      }

      if (chunkCount === 0) {
        console.warn(`[host] WARNING: zero chunks received from model. All streaming strategies failed.`);
      }

      // ── UI: finalize ──
      // Agent owns presentation generation via show_presentation tool.
      // Host no longer auto-emit final summary slide; the agent decides what, if anything, to show.

      await sendCompanionEvent(session, conversationId, runId, "companion.react", {
        mood: "presenting",
        stage: "presenting-left",
        expression: "happy",
        text: "I prepared a small presentation from the origin response.",
      });

      await session.sendUiEvent({
        type: "TEXT_MESSAGE_END",
        threadId: conversationId,
        runId,
        messageId,
      }, { stream: true, is_final: true });

      await session.sendDartc<GemmaPodChatDone>("gemmapod.chat.done", {
        request_id: runId,
      }, {
        stream: true,
        is_final: true,
      });

      await session.sendUiEvent({ type: "RUN_FINISHED", threadId: conversationId, runId }, {
        stream: true,
        is_final: true,
      });

      // Auto-emit manifest lifecycle events (on_run_finished)
      if (manifestEvents?.on_run_finished) {
        for (const ev of manifestEvents.on_run_finished) {
          await session.sendUiEvent({
            type: "CUSTOM",
            threadId: conversationId,
            runId,
            name: ev.name,
            value: ev.value,
          }, { stream: true, is_final: true });
        }
      }

      // ── Persist conversation ──
      try {
        conversations.set(this.podId, peerId, {
          messages: [...conversationMessages, { role: "assistant", content: assistantContent }]
            .slice(-MAX_CONVERSATION_MESSAGES),
          updatedAt: Date.now(),
        });
      } catch (e) {
        this.recordError(e, `conversation persist peerId=${peerId}`, false);
      }

      // Emit assistant response to the bus.
      if (assistantContent) {
        this.emitConversationEvent(peerId, {
          id: `assistant-${runId}`,
          type: "assistant",
          content: assistantContent,
          timestamp: Date.now(),
          metadata: { conversationId, runId, chunks: chunkCount },
        });
      }

      // Chat completed without throwing — clear any prior recoverable error.
      this.clearLastError();
    } catch (e) {
      console.error(`[host] AI SDK stream failed:`, e);
      if (e instanceof Error) {
        console.error(`[host] error name: ${e.name}, message: ${e.message}`);
        console.error(`[host] error stack: ${e.stack}`);
      }
      this.recordError(e, `chat runId=${runId}`, false);
      this.emitConversationEvent(peerId, {
        id: `error-${runId}`,
        type: "error",
        content: (e as Error).message,
        timestamp: Date.now(),
        metadata: { conversationId, runId, code: "chat_failed" },
      });
      try {
        await session.sendUiEvent({
          type: "RUN_ERROR",
          threadId: conversationId,
          runId,
          message: (e as Error).message,
          code: "chat_failed",
        }, { stream: true, is_final: true });
        await sendCompanionEvent(session, conversationId, runId, "companion.react", {
          mood: "fallback",
          expression: "muted",
          text: "The origin hit an error while preparing that.",
        }).catch(() => {});
        await session.sendDartc("dartc.error", {
          code: "chat_failed",
          message: (e as Error).message,
          request_id: req.request_id,
        });
      } catch (notifyErr) {
        console.warn(`[host] failed to notify visitor of chat error:`, notifyErr);
      }
    } finally {
      this.inflightChats.delete(abortController);
    }
  }

  // ── crypto helpers ──────────────────────────────────────────────────────

  private loadCore(): GemmaPodCoreModule {
    if (!this.coreModule) {
      this.coreModule = _require("@gemmapod/core/node") as GemmaPodCoreModule;
    }
    return this.coreModule;
  }

  private generateSessionKey(): SessionKey {
    const key = this.loadCore().GemmaPodCore.generateKey();
    return { publicKey: key.publicKey, secretKey: hexToBytes(key.secretKey) };
  }

  private async verifyDartc(envelope: DartcEnvelope, publicKeyHex: string): Promise<boolean> {
    return verifyEnvelope(envelope, (bytes, signature) =>
      this.loadCore().GemmaPodCore.verifyBytes(bytes, b64ToBytes(signature), hexToBytes(publicKeyHex)),
    );
  }

  private agentCardForSession(session: DartcPeerSession): A2AAgentCard {
    const manifest = session.manifest;
    return agentCardFromManifest(
      manifest ?? { name: this.podId, model: this.config.model },
    );
  }

  /** Run periodic cleanup: drop dead peer connections from the active set. */
  reapDeadPeers(): void {
    for (const [sid, pc] of this.activePeers) {
      if (pc.connectionState === "closed" || pc.connectionState === "failed") {
        this.activePeers.delete(sid);
        this.pendingCandidatesBySession.delete(sid);
        if (this._peers.delete(sid)) {
          this.emitPodEvent({
            id: nextId(),
            type: "peer_left",
            message: `peer reaped: ${sid.slice(0, 8)}...`,
            timestamp: Date.now(),
            metadata: { sessionId: sid, reason: pc.connectionState },
          });
        }
      }
    }
  }
}

// ── module-level helpers ─────────────────────────────────────────────────

async function sendCompanionEvent(
  session: DartcPeerSession,
  threadId: string,
  runId: string,
  name: string,
  value: unknown,
  dartc: DartcMetadata = { stream: true },
): Promise<void> {
  await session.sendUiEvent({
    type: "CUSTOM",
    threadId,
    runId,
    name,
    value,
  }, dartc);
}

async function streamDelta(
  session: DartcPeerSession,
  conversationId: string,
  runId: string,
  messageId: string,
  delta: string,
  chunkCount: number,
): Promise<void> {
  if (chunkCount === 1) {
    console.log(`[host] first content chunk: ${JSON.stringify(delta.slice(0, 80))}`);
    await sendCompanionEvent(session, conversationId, runId, "companion.react", {
      mood: "presenting",
      stage: "presenting-left",
      expression: "talking",
      text: "Response is streaming into the page.",
    }, { stream: true, chunk_id: chunkCount, is_final: false });
  }

  await session.sendUiEvent({
    type: "TEXT_MESSAGE_CONTENT",
    threadId: conversationId,
    runId,
    messageId,
    delta,
  }, {
    stream: true,
    chunk_id: chunkCount,
    is_final: false,
  });

  await session.sendDartc<GemmaPodChatDelta>("gemmapod.chat.delta", {
    request_id: runId,
    delta,
  }, {
    stream: true,
    chunk_id: chunkCount,
    is_final: false,
  });
}

function latestUserPrompt(messages: Array<{ role: string; content: string }>): string {
  return [...messages].reverse().find((message) => message.role === "user")?.content.trim() ?? "";
}

function podEventsFromRaw(raw: Record<string, unknown> | undefined): PodEventsConfig | undefined {
  const events = raw?.events;
  if (!events || typeof events !== "object") return undefined;
  return events as PodEventsConfig;
}

function publicKeyFromAgent(from: string, payload: unknown): string | null {
  const fromKey = from.split(":").at(-1);
  if (fromKey && /^[0-9a-f]{64}$/i.test(fromKey)) return fromKey;
  const agentId = (payload as DartcHelloPayload | undefined)?.agent_id;
  const payloadKey = agentId?.split(":").at(-1);
  return payloadKey && /^[0-9a-f]{64}$/i.test(payloadKey) ? payloadKey : null;
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error("invalid hex length");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function b64ToBytes(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}
