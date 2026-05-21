# Multi-Pod Supervisor — Design

| | |
|---|---|
| Status | Draft, pending approval |
| Date | 2026-05-21 |
| Owner | Raj Kushawaha |
| Affected packages | `@gemmapod/origin`, `gemmapod` (CLI) |
| Out of scope | Signal server changes, dartc protocol changes, browser fallback changes |

## 1. Motivation

Today, `gemmapod run <pod>` boots one daemon for one pod: one signaling connection, one conversation store, one dashboard, one Ollama proxy. Owners with several pods (a business card, a restaurant agent, a support agent) must run several terminal sessions, watch several dashboards, and reason about several `~/.gemmapod/origin.sqlite` files. The dashboard already *lists* sibling pods on disk but can only show them as `stopped` — there is no runtime that owns more than one.

We want a single local supervisor that hosts N pods concurrently, with one unified dashboard for fleet management — create, start, stop, publish, and read every conversation happening across every locally-running agent.

This is a single-owner, single-machine design. Multi-tenant SaaS hosting is not the supervisor's job.

## 2. Pod consumers — architectural framing

A **pod** is the source of truth. It owns identity, persona, system prompt, owner signing key, tool registry, and conversation memory. The supervisor (`@gemmapod/origin`) is the **only thing that runs a pod**.

Everything else — including `gemmapod.com` — is a **consumer**. Consumers reach a pod via the signaling/WebRTC path the supervisor already exposes today:

| Consumer | What it is | How it talks to the pod |
|---|---|---|
| **Shim HTML** (primary, today) | Single signed `.html` file emailable/embeddable | Embeds `@gemmapod/browser`, opens WebRTC via the signaling broker to the supervisor |
| **Developer embed** | A dev drops the shim (or `@gemmapod/browser`) into their own website | Same WebRTC path as above |
| **`gemmapod.com` publish** | Hosted page at a stable URL given to the pod owner | A web page that runs `@gemmapod/browser` against the signaling broker — architecturally identical to a shim, just hosted by us |
| **Local dashboard** (new in this design) | The supervisor's bundled fleet UI | In-process / loopback HTTP. Sees the pod from the inside; the others see it from the outside. |
| **Third-party UI** (future, see §9.2) | Someone else's React app, TUI, Electron wrapper, mobile client | Loopback HTTP against the supervisor's `/api/v1/*` API |

The important consequence: **"publishing a pod to `gemmapod.com`" is not a new flow inside the supervisor**. The supervisor's signaling registration is what makes the pod reachable, and `gemmapod.com` is just another peer that connects through the same channel. The "upload" step on `gemmapod.com` is generating a stable public URL that hosts a shim-equivalent page; it does not move state or compute server-side. The pod stays local; only the convenience of "a URL anyone can open" is centralized.

### 2.1 Future facilitator role for `gemmapod.com` (deferred)

Today: when the local supervisor is offline, the `gemmapod.com` page shows "offline" — the pod is simply unreachable.

Phase 1 (small, when needed): `gemmapod.com` displays a cached "offline" card with the pod's name and persona so visitors get a graceful message, not a connection error.

Phase 2 (much later, explicitly out of scope for this design): `gemmapod.com` optionally takes over LLM serving from a cloud Gemma instance, so the agent remains partially functional while the local supervisor is down, syncing conversation state back when the supervisor returns. This requires server-side conversation persistence, conflict resolution on rejoin, and an owner opt-in. Not built now; flagged so we don't paint ourselves into a corner.

The current design enables phase 1 trivially (any consumer can read "is the pod online?" from signaling). Phase 2 will need additional plumbing on both `gemmapod.com` and the supervisor — out of scope here, but the consumer model above is the right mental anchor for that conversation.

## 3. Non-goals

- Multi-tenant isolation (untrusted pod code, per-tenant quotas, OS sandboxing). Pods are the owner's own and trusted.
- Cluster mode (multiple supervisor hosts coordinating). One supervisor per machine.
- Changes to `pod.toml`, owner key handling, dartc, the signal server, or the in-browser WebGPU fallback. Local-only refactor.
- Phase-2 cloud facilitator described in §2.1.
- Backwards compatibility with `gemmapod@0.3.0` clients. This design ships as a coordinated bump of every workspace package.

## 4. Component architecture

```
┌─────────────────────── gemmapod supervisor (one Node process) ──────────────────────────┐
│                                                                                         │
│   ┌─────────────┐    ┌────────────────────────────────────────────────────────────┐    │
│   │ CLI server  │    │  PodRegistry  Map<podId, PodRuntime>                       │    │
│   │ (HTTP on    │◄──►│                                                            │    │
│   │  dashboard  │    │   ┌───────────┐ ┌───────────┐ ┌───────────┐                │    │
│   │  port,      │    │   │PodRuntime │ │PodRuntime │ │PodRuntime │  ...           │    │
│   │  loopback)  │    │   │  raj      │ │ business  │ │ restaurant│                │    │
│   └─────────────┘    │   │ · WSS     │ │ · WSS     │ │ · WSS     │                │    │
│         ▲            │   │ · key     │ │ · key     │ │ · key     │                │    │
│         │            │   └─────┬─────┘ └─────┬─────┘ └─────┬─────┘                │    │
│         │            └─────────┼─────────────┼─────────────┼──────────────────────┘    │
│         │                      ▼             ▼             ▼                            │
│         │            ┌─────────────────────────────────────────────────────────┐        │
│         │            │ SupervisorAdapter (injected into every PodRuntime)      │        │
│         │            │  · ollamaUrl   · eventBus.publish()                     │        │
│         │            │  · conversationStore(podId, peerId)                     │        │
│         │            └─────────────────────────────────────────────────────────┘        │
│         │                                  │                                            │
│         ▼                                  ▼                                            │
│   ┌──────────────────────────┐    ┌──────────────────────┐                              │
│   │  Dashboard (Hono)        │    │  Shared services     │                              │
│   │  · /                     │    │  · OllamaClient      │                              │
│   │  · /pods/:id             │    │  · EventBus          │                              │
│   │  · /pods/:id/peers/:pid  │    │  · ConversationStore │                              │
│   └──────────────────────────┘    │    (one sqlite file) │                              │
│                                    │  · ~/.gemmapod/     │                              │
│                                    │     state.json      │                              │
│                                    └──────────────────────┘                              │
└─────────────────────────────────────────────────────────────────────────────────────────┘
       ▲                                ▲                                ▲
       │ HTTP (browser)                 │ thin CLI (sibling shell)       │ outbound WSS per pod
  http://localhost:NNNN            `gemmapod add ./biz`                  signal.gemmapod.com
```

### 4.1 `Supervisor`
Long-lived class. Owns shared services and the registry. Constructed once per process. Exposes lifecycle (`start`, `shutdown`), event bus, conversation store, and HTTP server.

### 4.2 `PodRegistry`
Thin wrapper around `Map<podId, PodRuntime>`. Add / remove / lookup. Emits `pod_added` / `pod_removed` supervisor-scoped events on change. Persists membership to `~/.gemmapod/state.json` on every mutation.

### 4.3 `PodRuntime`
Self-contained per-pod runtime. Hoisted out of today's `daemon.ts`. Constructor takes:

```ts
interface PodRuntimeConfig {
  podId: string;
  podDir: string;
  manifest: SignedPodManifest;       // parsed pod.toml + owner key
  signalUrl: string;
  model: string;
}

interface SupervisorAdapter {
  ollamaUrl: string;
  emitEvent(env: EventEnvelope): void;
  conversationStore(podId: string, peerId: string): ConversationStore;
}

class PodRuntime {
  constructor(config: PodRuntimeConfig, adapter: SupervisorAdapter);
  async start(): Promise<void>;        // opens WSS, registers signaling
  async stop(): Promise<void>;         // closes channels, flushes
  get status(): "starting" | "running" | "error" | "stopped";
  get peers(): readonly PeerSession[];
  readonly podId: string;
}
```

The `podId` is bound at construction time and stamped onto every event the runtime publishes. By construction, a `PodRuntime` cannot emit an event tagged with another pod's id — cross-pod event leakage is a compile-time impossibility, not a runtime discipline issue.

### 4.4 `EventBus`
Singleton on the supervisor. Three subscription scopes (see §7). Subscribers are async iterables; SSE endpoints adapt them to `text/event-stream`. Backpressure: bounded per-subscriber queue (drop-oldest on overflow, log a counter).

### 4.5 Isolation note
All pods share one V8 isolate, one heap, one Node runtime. Isolation is *logical*, not enforced — pods don't share code paths because the `PodRuntime`/`SupervisorAdapter` boundary forces every cross-pod interaction through the bus. If the threat model ever changes (untrusted pod-supplied JS, memory ceilings, native crash isolation), the same `PodRuntime` class can be hosted in `worker_threads` (V8 isolate per pod) or `child_process` (OS process per pod) without changing the supervisor or dashboard. Deferred until there is a concrete need.

## 5. Lifecycle & discovery

### 5.1 Discovery file

`~/.gemmapod/supervisor.json`:
```json
{
  "pid": 12345,
  "port": 55525,
  "token": "<32 random bytes hex>",
  "version": "0.4.0",
  "startedAt": 1747800000000
}
```

Written on startup via `O_EXCL` create (loser of a startup race falls back to thin-client mode). Deleted on clean shutdown. Mode `0600`. The `token` is a 256-bit value rendered as 64 hex characters.

Every CLI command begins by reading this file:
- Missing → no supervisor.
- Present but PID dead, or `GET /api/v1/supervisor` times out at 3s → stale, delete and treat as missing.
- Present and reachable → thin-client mode.

### 5.2 Command behavior

| Command | If no supervisor | If supervisor running |
|---|---|---|
| `gemmapod run <pod>` | Spawn supervisor in **foreground**, register pod, stream that pod's logs to stdout, block until SIGINT | POST `/api/v1/pods`, print URL, exit immediately |
| `gemmapod start [--detach] [--resume]` | Spawn supervisor (fg or detached); `--resume` re-registers pods from `state.json` | Error: "already running at http://localhost:NNNN" |
| `gemmapod list` / `gemmapod ls` | "no supervisor running" | `GET /api/v1/pods`, table output |
| `gemmapod stop <pod>` | "not running" | `POST /api/v1/pods/<id>/stop` |
| `gemmapod stop` | "not running" | Graceful supervisor shutdown |
| `gemmapod logs <pod> [-f]` | "not running" | `GET /api/v1/pods/<id>/events`, SSE if `-f` |
| `gemmapod rebuild <pod>` | (unchanged: local rebuild, no supervisor) | (unchanged) |
| `gemmapod create` | (unchanged: wizard, no supervisor) | (unchanged) |

The foreground `gemmapod run` doubles as the supervisor when none exists. No separate "service" concept — first arrival runs the show. Closing that terminal (or Ctrl-C) sends SIGINT to the supervisor, which gracefully stops every pod and removes `supervisor.json`. `--detach` is the escape hatch for "I want it to keep running."

Subsequent `gemmapod run` calls in other terminals **never become a new supervisor**. They `POST /api/v1/pods` against the existing one and exit immediately — they are clients, not co-supervisors. The intuition: the supervisor is a manager; `gemmapod run` says "manage this pod"; `gemmapod stop` says "stop managing this pod" (or, bare, "stop being a manager"). The two verbs do not overlap.

### 5.3 State persistence and resume

`~/.gemmapod/state.json` is **always written** after every registry mutation:
```json
{
  "version": 1,
  "pods": [
    { "podId": "raj", "podDir": "/Users/raj/raj-agent", "addedAt": ... },
    { "podId": "business-card", "podDir": "/Users/raj/biz", "addedAt": ... }
  ]
}
```

It is **only read** when `gemmapod start --resume` (or `gemmapod resume`) is invoked. Without `--resume`, a fresh supervisor starts empty. The state file is a recovery aid, never the source of truth for "what should run."

### 5.4 Failure modes accepted

- Startup race: two concurrent first-time `gemmapod run` invocations. Mitigation: `O_EXCL` create on `supervisor.json`. Loser becomes thin client.
- Unclean death (SIGKILL, OOM): pidfile is stale until next CLI command sweeps it. Acceptable.
- Native crash in `node-datachannel`: takes the whole supervisor down. Documented; if this ever bites in practice, that's the trigger to graduate the affected pod to subprocess isolation.

## 6. HTTP API

One Hono server, one port, three route groups:

```
/api/v1/supervisor/*    — control plane (CLI clients)
/api/v1/pods/*          — pod data plane (fleet ops + per-pod state)
/                       — dashboard SPA + static assets (unless --headless)
```

All paths versioned as `/api/v1/` from day one so future shape changes can ship behind a new version without breaking external clients.

### 6.1 Control plane (new)
```
GET    /api/v1/supervisor          → { pid, version, startedAt, podCount }
POST   /api/v1/supervisor/shutdown → graceful stop
```

### 6.2 Pod plane
```
GET    /api/v1/pods
POST   /api/v1/pods                            body: { dir }       — add and start
GET    /api/v1/pods/:id
POST   /api/v1/pods/:id/stop
POST   /api/v1/pods/:id/restart
GET    /api/v1/pods/:id/events                 — recent pod-scoped events
GET    /api/v1/pods/:id/events/stream          — SSE, pod-scoped
GET    /api/v1/pods/:id/peers
GET    /api/v1/pods/:id/peers/:peerId/events/stream  — SSE, conversation-scoped
GET    /api/v1/pods/:id/peers/:peerId/messages — paginated history
GET    /api/v1/events/stream                   — SSE, all events (admin/debug)
GET    /api/v1/ollama                          — Ollama health (existing, kept)
GET    /api/v1/templates                       — Build templates (existing, kept)
POST   /api/v1/build                           — Pod scaffold builder (existing, kept)
```

Existing single-pod routes that today live at `/api/...` (no version prefix) are removed in this release. No deprecation window — pre-1.0 software, coordinated bump.

### 6.3 Auth

Loopback-only bind (`127.0.0.1`). The 256-bit token from `supervisor.json` (see §5.1) is required as the `X-Gemmapod-Token` header on every `/api/v1/*` request. The bundled browser dashboard fetches the token once on load from `GET /auth`, the single endpoint that does not require the header — it returns the token only when the request's `Host` resolves to `127.0.0.1`/`localhost` and `Origin` is loopback. Third-party UIs and CLI clients read the token directly from `~/.gemmapod/supervisor.json`.

### 6.4 CORS

`Access-Control-Allow-Origin` permits any `http://localhost:*` or `http://127.0.0.1:*` origin. Lets a separately-running dev UI (e.g. Vite at `:3000`) hit the supervisor API during development.

## 7. Event scopes

Three scopes, strictly partitioned:

| Scope | Key | Examples |
|---|---|---|
| `conversation` | `(podId, peerId)` | user message, assistant reply, tool_call, tool_result, UI event (e.g. `mood=happy`), typing indicator |
| `pod` | `podId` | pod started/stopped, signal connected/disconnected, peer joined/left, Ollama error |
| `supervisor` | (global) | supervisor up, pod added/removed from registry, Ollama process up/down |

```ts
type EventEnvelope =
  | { scope: "conversation"; podId: string; peerId: string; event: ChatEvent }
  | { scope: "pod"; podId: string; event: PodLifecycleEvent }
  | { scope: "supervisor"; event: SupervisorEvent };
```

`PodRuntime.emit(event)` accepts the inner event and stamps `podId` + optional `peerId` from the runtime's bound context. The runtime cannot emit with another pod's id. (A "conversation" here = the entire history with one peer; if we later need to bracket separate sessions per peer, a `sessionId` becomes additive to the key.)

`EventBus.subscribe(filter)` accepts a filter shape:
```ts
type EventFilter =
  | { scope: "all" }
  | { scope: "pod"; podId: string }
  | { scope: "conversation"; podId: string; peerId: string }
  | { scope: "supervisor" };
```

The bus routes by scope key; subscribers only receive matching envelopes. The dashboard's three SSE routes each subscribe with one filter shape, so client-side filtering is not required.

**Concrete trace.** Pod `A` is chatting with visitor `X`. The LLM calls `set_mood("happy")`. Two things happen:
1. A DARTC frame is sent over `A↔X`'s data channel; visitor X's UI updates.
2. A `conversation`-scoped event `{ podId: "A", peerId: "X", event: { type: "ui_event", content: { tool: "set_mood", args: { mood: "happy" }}}}` is published.

The browser tab viewing `Pod A > Visitor X` receives it. The tab viewing `Pod A > Visitor Y` does not. No tab on Pod B receives it.

## 8. Storage

Single sqlite file at `~/.gemmapod/origin.sqlite`. Schema partitions all conversation rows by `(podId, peerId)`. Events partition by `(podId, peerId?)` per scope. Isolation comes from the key, not the file.

`~/.gemmapod/state.json` for supervisor-resume (see §5.3).

`~/.gemmapod/supervisor.json` for discovery (see §5.1).

If filesystem-level isolation is ever needed (per-pod encryption, per-pod export/delete UX), the path becomes `~/.gemmapod/pods/<podId>/{conversations,events}.sqlite`. One-line change to where the stores are opened. Not done now.

## 9. UI strategy

### 9.1 Default: Preact + htm

The bundled dashboard ships as a single `dist/dashboard/static/index.html` containing inline CSS, a `<script type="module">` that imports Preact + htm + hooks, and the app code. No JSX, no build step.

Two ship modes:
- **Dev**: import from `https://esm.sh/htm/preact/standalone` and `https://esm.sh/preact/hooks` directly. Zero build.
- **Release**: `pnpm build` runs a small esbuild step that inlines the runtime into the file. No CDN dependency at runtime. ~10 LOC added to the build script.

Three views, three routes, three SSE subscriptions:
- `/` — Fleet (`GET /api/v1/pods` + supervisor SSE for pod_added/removed badges)
- `/pods/:id` — Pod (pod SSE + peer list)
- `/pods/:id/peers/:peerId` — Conversation (conversation SSE + paginated history)

### 9.2 Headless and bring-your-own-UI

The supervisor's API is the product; the bundled UI is one client. Two flags on the supervisor:

- `--headless` — do not mount `/` or static assets. Only `/api/v1/*` is served. Use case: power user runs the supervisor as a background service and uses CLI only, or a remote UI hits it over a tunnel.
- `--ui-dir <path>` — serve a different static directory at `/`. Use case: a community React dashboard, a custom restaurant ops panel, an Electron wrapper.

Static path resolution:
- If `--headless` is set, no static assets are mounted on `/`. Done.
- Otherwise, the supervisor serves from `--ui-dir <path>` if provided, else from the bundled `<origin-package>/dist/dashboard/static` resolved via `import.meta.url` (immune to `cwd` — this is the post-0.3.0 fix).

### 9.3 What we are not committing to (yet)

- Separate `@gemmapod/dashboard-ui` npm package
- `@gemmapod/supervisor-client` TypeScript SDK
- OpenAPI spec generation
- Runtime UI plugin manifests

The API contract and the two flags are sufficient to unblock all of the above when a concrete need appears.

## 10. Error boundaries

Two layers of containment:

1. **Per-pod try/catch at every async boundary inside `PodRuntime`** — signal `onmessage`, WebRTC `ondatachannel`, Ollama HTTP responses, sqlite writes. Failures emit a `pod`-scoped `error` event, set `status: "error"`, do not remove the pod from the registry, do not affect siblings.
2. **Supervisor `process.on('uncaughtException')` and `unhandledRejection`** — last-resort net. Logs with pod context if derivable. Does not exit.

Explicitly not handled: heap corruption, OOM, native module segfaults. Those are subprocess-isolation problems; if they bite in practice, that is the trigger to graduate the affected pod to `worker_threads` or `child_process`.

## 11. Migration plan

Concrete changes from today's `@gemmapod/origin@0.3.0`:

| Area | Today | After |
|---|---|---|
| `daemon.ts` | `startDaemon(config)` runs one pod inline | Split into `Supervisor` class + `PodRuntime` class. `startDaemon` becomes "start supervisor with one pod" for the foreground `gemmapod run` path. |
| `DaemonState` | Per-process singletons | `Supervisor` holds shared services; `PodRuntime` holds per-pod state. |
| `dashboard/server.ts` | Module-level `eventStore`, `subscribers` | Both move onto `Supervisor.eventBus`. Routes accept `podId`/`peerId` filters. |
| `pushEvent(event)` | Free function, no scoping | `podRuntime.emit(event)` only; runtime stamps scope keys. |
| `gemmapod run` | Blocks on single daemon | Reads `supervisor.json` first; spawns or attaches. |
| CLI ↔ supervisor IPC | None | Hono routes + thin clients for `add` / `list` / `stop` / `logs`. Token from `supervisor.json`. |
| Conversation store | One sqlite, implicit scoping | Same sqlite, rows keyed by `(podId, peerId, conversationId)`. Additive schema. |
| Dashboard UI | 1117-line single-view vanilla `index.html` | Preact + htm rewrite, three views, three SSE subscriptions. |
| API paths | `/api/...` (unversioned) | `/api/v1/...`. No deprecation; coordinated bump. |
| Workspace dep range in `gemmapod` CLI | `workspace:*` (rewrites to exact at publish) | `workspace:^` so future origin patches flow to existing CLI installs. |

Total estimated effort: **a long afternoon on the runtime refactor + a focused day on the CLI client and supervisor lifecycle + a day on the dashboard rewrite**. No new runtime dependencies (Preact + htm are bundled, not deps). Esbuild is already common; if not already in the workspace it joins as a devDependency on `@gemmapod/origin`.

## 12. Testing

- **`PodRuntime` unit tests** — instantiate two runtimes against an in-memory event bus and a fake Ollama. Assert: emitting on A never reaches B's subscriber. Cross-pod isolation as an enforced property, not a discipline.
- **`EventBus` unit tests** — verify scope filtering, drop-oldest backpressure, subscriber cleanup on disconnect.
- **Supervisor integration test** — spin a supervisor, POST `/api/v1/pods` twice, subscribe two SSE streams, inject a fake LLM event into one runtime, assert it arrives only on the matching stream.
- **CLI lifecycle test** — exec `gemmapod run` in one process, exec `gemmapod list` in another, assert it sees the pod; exec `gemmapod stop`, assert clean exit and `supervisor.json` is gone. Use `tsx` to drive the CLI in-process so test runs are fast.
- **Tarball install test** — `pnpm pack`, install into a temp dir, run the CLI, assert the dashboard serves and `gemmapod list` round-trips. Catches "missing files in `files:` array" class bugs (the one we just fixed in 0.3.0).
- **Conversation isolation test** — two pods, two visitors each, exchange messages; assert sqlite rows partition cleanly by `(podId, peerId)` and that no API query returns rows for a different key.

## 13. Future work, explicitly deferred

- Worker-thread or subprocess isolation per pod (graduate path documented in §4.5)
- Per-pod sqlite files (motivation: encryption, export, delete)
- Multi-host supervisor coordination
- Separate `@gemmapod/dashboard-ui` package and `@gemmapod/supervisor-client` SDK
- OpenAPI spec generation
- Runtime UI plugin manifests
- launchd / systemd integration for true autostart
- Auth model for non-loopback access (e.g. expose supervisor over Tailscale)

Each of these has a concrete trigger condition; none pay for themselves before that trigger.
