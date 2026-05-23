# `@gemmapod/host` (local Host runtime)

The piece that runs on the pod owner's machine. Connects to the cloud
signaling broker, registers itself for one or more pod ids, and completes
WebRTC handshakes locally with each visitor. Chat bytes flow peer-to-peer
through the resulting DARTC/WebRTC data channel — the broker never sees
them.

## What it does

1. Opens a persistent connection to the signaling broker (HTTPS →
   WebSocket upgrade) with exponential-backoff reconnect.
2. Sends `{t:"register", podId}`. From then on, the cloud routes any
   visitor offer for that pod id to this socket.
3. For each incoming `{t:"offer", sessionId, sdp}`:
   - Creates a fresh `RTCPeerConnection` (node-datachannel's W3C polyfill).
   - Completes negotiation, returns `{t:"answer", sessionId, sdp}`.
   - Waits for the visitor's data channel `dartc.v0` to open.
4. On the data channel: speaks DARTC v0.2 only. The Host verifies the
   visitor's signed `dartc.hello`, sends its own signed `dartc.hello`,
   advertises an A2A-shaped Agent Card on `a2a.discovery`, then accepts
   signed `gemmapod.chat.request` envelopes. If a signed manifest is
   present, the Host verifies it with the same Rust/WASM core used by
   the browser, replaces the caller-provided system prompt with the signed
   prompt, and exposes only locally-registered tools whose names appear in
   the signed manifest. It then forwards to
   `${OLLAMA_URL}/v1/chat/completions` (OpenAI-compatible) and streams the
   response back as signed `gemmapod.chat.delta` envelopes followed by
   `gemmapod.chat.done`.

The browser shim sends a stable pod-scoped `conversation_id` in
`dartc.hello` and `gemmapod.chat.request`. The Host persists conversation
memory keyed by `podId + conversation_id` in SQLite, so a browser refresh
creates a new WebRTC peer but resumes the same logical chat. By default
the database is `~/.gemmapod/host.sqlite`; set `GEMMAPOD_HOST_DB` to
override it. If the local Node runtime does not expose `node:sqlite`, the
Host logs a warning and falls back to process memory.

Alongside the chat delta topics, the Host emits signed
`gemmapod.ui.event` envelopes. These are AG-UI-shaped DARTC-native
events for run lifecycle (`RUN_*`), assistant text streaming
(`TEXT_MESSAGE_*`), tool-call visibility (`TOOL_CALL_*`), state
snapshots/deltas (`STATE_*` — RFC 6902 JSON Patch), chat history
rehydration (`MESSAGES_SNAPSHOT`, used after a reconnect to the same
`conversation_id`), activity panels (`ACTIVITY_*`), and custom UI actions
(`CUSTOM`).

The protocol uses Ollama's OpenAI-compat path so the same code works
against local Ollama, Ollama Cloud proxied models, or any other
OpenAI-shaped server.

## DARTC + A2A discovery

Each WebRTC peer gets an ephemeral Ed25519 DARTC session key. DARTC
signatures cover the canonical JSON envelope; the signed pod manifest
remains the authority for pod identity, system prompt, transport config,
and tool allow-list.

Supported topics today:

| topic | purpose |
|-------|---------|
| `dartc.hello` | Session-key and topic negotiation. |
| `dartc.ack` | Acknowledge control messages. |
| `dartc.error` | Signed protocol/application errors. |
| `a2a.discovery` | Exchange A2A-shaped Agent Cards. |
| `gemmapod.chat.request` | Browser-to-Host chat request. |
| `gemmapod.chat.delta` | Origin-to-browser streamed text/reasoning delta. |
| `gemmapod.chat.done` | End of chat stream. |
| `gemmapod.ui.event` | Signed frontend/runtime event stream (schema `dartc.ui.event/0.1`). |

The Host Agent Card is derived from the verified signed manifest: pod
name, persona, signed tools as skills, DARTC extension metadata, pod id,
and owner public key.

Conversation continuity is intentionally separate from WebRTC identity:
each refresh gets a fresh peer connection and ephemeral DARTC key, while
the signed payload carries the stable `conversation_id`.

## Start the Host

There is no separate "start with Agent Card" command. A2A Agent Card
exchange happens automatically after a visitor pod connects:

1. The Host registers each pod (from its `pod.toml`) with the signaling
   broker.
2. A browser pod opens WebRTC and the `dartc.v0` data channel.
3. Both sides exchange signed `dartc.hello` envelopes.
4. The Host sends its A2A-shaped Agent Card on `a2a.discovery`.
5. Chat continues on signed `gemmapod.chat.*` topics.

Day-to-day, you run the Host via the unified `gemmapod` CLI:

```sh
gemmapod start                  # foreground, no pods yet
gemmapod start --detach         # background
gemmapod run ./my-pod           # start (if needed) and register one pod
gemmapod run ./my-pod --port 57500 --model gemma4:e4b
```

Pod-level settings (signal URL, pod id, owner pubkey, model) live in
each pod's `pod.toml`. Process-level settings come from env vars or
flags — see **Configuration** below.

For production, set `OWNER_PUBKEY` inside the pod's `pod.toml`. When
set, the Host rejects signed manifests from any other owner before
tools are exposed.

If startup fails with
`Cannot find module '../../../build/Release/node_datachannel.node'`,
rebuild the native WebRTC binding:

```sh
pnpm --filter @gemmapod/host rebuild node-datachannel
```

## Local development

```sh
ollama serve                                # if not already
ollama pull gemma4:e4b                      # one-time
pnpm dev:signal                              # in another shell
pnpm dev:host                             # this package
```

## Configuration

Process-level (Host itself):

| env / flag                | default                       | meaning                                                                 |
|---------------------------|-------------------------------|-------------------------------------------------------------------------|
| `--port <n>` / `GEMMAPOD_PORT` | first free in `57447..57456` | Loopback port for the HTTP API + dashboard.                              |
| `OLLAMA_URL`              | `http://localhost:11434`      | Where to proxy chat requests.                                            |
| `GEMMAPOD_HOST_DB`        | `~/.gemmapod/host.sqlite`     | SQLite path for conversation memory.                                     |
| `GEMMAPOD_CONTACT_JSON`   | unset                         | JSON returned by the built-in `share_contact` tool.                      |

Per-pod (in each pod's `pod.toml`):

| field                       | meaning                                                                |
|-----------------------------|------------------------------------------------------------------------|
| `pod_id`                    | Pod id the Host registers for at the signaling broker.                 |
| `[transport.dartc].signal_url` | Signaling endpoint. `wss://signal.gemmapod.com/signal` by default. (Legacy key `[transport.webrtc]` still accepted.) |
| `[owner].pubkey`            | Optional Ed25519 owner key the signed manifest must match.             |
| `model`                     | Default Ollama (or OpenAI-compat) model name.                          |

## Signed tool runtime

Packed pods carry the signed manifest inside DARTC hello/chat payloads.
The Host verifies that manifest, checks it is for the pod's registered
id, optionally checks the owner pubkey, and intersects the signed
`[[tools]]` allow-list with the local tool registry.

The built-in local tools are:

| tool               | behavior |
|--------------------|----------|
| `share_contact`    | Returns `GEMMAPOD_CONTACT_JSON`, or Raj's default public contact payload. |
| `show_project`     | Returns a short project summary. |
| `package_demo_pod` | Returns instructions for building/deploying a demo pod. |

### UI event tools (Host-provided)

The Host also ships **UI event tools** that emit DARTC `CUSTOM` events
to drive the visitor's UI. These are registered by the Host, not declared
in the manifest:

| Category | Tools | Description |
|----------|-------|-------------|
| **Generic** (auto-registered) | `show_presentation`, `set_state`, `send_custom_event` | Work for any host |
| **Companion** (opt-in) | `react_companion`, `say_companion` | For hosts with a 3D avatar |

Generic tools are auto-registered when you provide a `sendUiEvent` callback.
Companion tools must be passed explicitly via `uiTools: buildCompanionTools(...)`.

```ts
import { createMastra, buildCompanionTools } from "@gemmapod/host";

const mastra = createMastra({
  // ...
  sendUiEvent: mySendUiEvent,
  uiTools: buildCompanionTools(mySendUiEvent), // opt-in
});
```

Unsigned widget mounts still work, but they do not expose tools. A tool
call is rejected unless the name is both signed into the manifest and
implemented locally by the Host.

In production, start the Host via the unified CLI:

```sh
gemmapod start                # foreground
gemmapod start --detach       # background
gemmapod run ./my-pod         # start (if needed) and register a pod
```

Per-pod settings (signal URL, pod id, owner pubkey, model) live in each
pod's `pod.toml`.


## End-to-end smoke test

`scripts/e2e.ts` plays the visitor side over the cloud-mediated path:

```sh
# requires signal + Host + ollama all running
pnpm --filter @gemmapod/host exec tsx scripts/e2e.ts
```

A green run streams a Gemma 4 reply over a real DARTC/WebRTC data
channel.

## Deploy

The owner runs this on their own machine — that's the entire point. There
is no managed deploy target. Typical setups:

- **Mac mini at home.** `gemmapod start --headless` under `launchd` or
  `pm2`.
- **Raspberry Pi.** Same, with Ollama serving smaller Gemma variants.
- **VPS / Cloud Run.** Works too — the Host only needs outbound HTTPS
  (WebSocket) and an Ollama endpoint to proxy to.
