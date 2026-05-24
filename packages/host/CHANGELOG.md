# @gemmapod/host

## 0.6.0

### Minor Changes

- 64df2fd: Add pod pause/resume lifecycle, dashboard CLI command, and contacts.json sidecar

  - **PodLifecycle**: Added `pause()` and `resume()` methods to PodRuntime. Pause tears down WebRTC + signaling but keeps the pod registered; resume reconnects seamlessly. Dashboard shows a toggle button (Pause/Resume) in the pods table and detail modal.
  - **Dashboard CLI**: New `gemmapod dashboard` (`gemmapod dash`) command that reads the host discovery file and opens the dashboard URL in the default browser. Cross-platform support (macOS, Linux, Windows).
  - **Dashboard frontend overhaul**: Complete rewrite of the bundled dashboard with 6 pages — Overview (stats, host info, Ollama models, live events), Pods (table + detail modal with Info/Conversations/Chat/Data/Actions tabs), Chat (pod selector, conversation list, live streaming responses via SSE), Events (full event stream), Data (sidecar file manager with inline form editor), and Build (template cards + scaffold builder).
  - **Sidecar data (contacts.json)**: `share_contact` tool now reads from `contacts.json` in the pod directory instead of hardcoded/env-var-only data. `gemmapod create` silently generates a contacts.json template when the share_contact tool is enabled. Dashboard Data page provides a form editor for contacts.json fields.
  - **Dashboard chat**: `ingestChatMessage()` method on PodRuntime enables HTTP-driven chat via the dashboard. `POST /api/v1/pods/:id/chat` API endpoint sends messages fire-and-forget with responses streaming via SSE.
  - **System prompt update**: Business card template updated to handle the case where contact info isn't configured — the agent politely says it's not set up yet instead of inventing data.

## 0.5.0

### Minor Changes

- Rename `transport.webrtc` config key to `dartc` across all packages, with backward-compatible fallback for legacy `webrtc` keys. The canonical field is now `DartcSpec`; old `WebrtcSpec` still deserializes correctly.

  Package renames to unify naming scheme:

  - `@gemmapod/browser` → `@gemmapod/embed` (browser shim → embeddable widget)
  - `@gemmapod/pack` → `@gemmapod/toolkit` (pack CLI → toolkit)
  - `@gemmapod/origin` → `@gemmapod/host` (origin daemon → host SDK)
  - `@gemmapod/cloud` → `@gemmapod/signal` (cloud service → signal)

  Host package restructuring: moved agent/tool implementation from `src/mastra/` to `src/llm/`, introduced new pod agent, updated `podRuntime.ts` and `httpServer.ts`, and revised README with updated API surface.

  CLI updates to `run`, `start`, `status` commands and publishing workflow cleanup.

### Patch Changes

- c7f50e0: Restore `podEventsFromRaw` helper lost during `origin` → `host` package rename. The function safely unwraps raw manifest event configs so that lifecycle hooks (`on_run_started`, `on_run_finished`) surface properly during agent chat runs.
- Updated dependencies
  - @gemmapod/core@0.5.0
  - @gemmapod/dartc@0.5.0

## 0.4.0

### Minor Changes

- feat: transport.webrtc → transport.dartc rename with backward compatibility

  - @gemmapod/core: WASM manifest now reads/emits `transport.dartc` with legacy `transport.webrtc` fallback
  - @gemmapod/dartc: agent card and transport types updated for dartc namespace
  - @gemmapod/gemmapod: CLI create/build now writes `[transport.dartc]`
  - @gemmapod/host: accepts `transport.dartc` with legacy fallback, adds integration test
  - @gemmapod/shim: WebRtcTransport renamed to DartcTransport, reads both transport keys
  - @gemmapod/toolkit: manifest writer uses `[transport.dartc]`, reader supports either key
  - @gemmapod/embed: rebuilt shim bundles with dartc rename

### Patch Changes

- Updated dependencies []:
  - @gemmapod/core@0.4.0
  - @gemmapod/dartc@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies []:
  - @gemmapod/core@0.3.1

## 0.3.0

### Minor Changes

- Refactor UI tools into generic + companion-specific categories

  - Extract `react_companion` and `say_companion` into new `buildCompanionTools()` in `mastra/tools/companion.ts`
  - `buildUiEventTools()` now only contains generic tools: `show_presentation`, `set_state`, `send_custom_event`
  - `createPodAgent()` accepts optional `uiTools` param; merges host-provided tools with generic UI tools
  - `getMastraInstance()` passes `uiTools` through to `createPodAgent()`
  - `daemon.ts` explicitly registers `buildCompanionTools()` for backward compatibility
  - System prompt dynamically lists only registered UI tools
  - Add `happy` to `CompanionMood` enum

### Patch Changes

- Updated dependencies []:
  - @gemmapod/core@0.3.0
  - @gemmapod/dartc@0.3.0

## 0.2.0

### Minor Changes

- Add unified `gemmapod` CLI with interactive `create` wizard, `run` daemon wrapper, and `rebuild` command. Refactor `@gemmapod/host` to export `startDaemon(config)` for programmatic use. Remove model names from A2A agent cards and `GemmaPodChatRequest`. Ground browser fallback model list in `gemmapod.com/api/browser-models`. Replace hardcoded HuggingFace paths with logical `tier` field in pod manifests.

### Patch Changes

- Updated dependencies []:
  - @gemmapod/dartc@0.2.0
