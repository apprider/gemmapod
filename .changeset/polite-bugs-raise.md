---
"@gemmapod/host": minor
"gemmapod": minor
---

Add pod pause/resume lifecycle, dashboard CLI command, and contacts.json sidecar

- **PodLifecycle**: Added `pause()` and `resume()` methods to PodRuntime. Pause tears down WebRTC + signaling but keeps the pod registered; resume reconnects seamlessly. Dashboard shows a toggle button (Pause/Resume) in the pods table and detail modal.
- **Dashboard CLI**: New `gemmapod dashboard` (`gemmapod dash`) command that reads the host discovery file and opens the dashboard URL in the default browser. Cross-platform support (macOS, Linux, Windows).
- **Dashboard frontend overhaul**: Complete rewrite of the bundled dashboard with 6 pages — Overview (stats, host info, Ollama models, live events), Pods (table + detail modal with Info/Conversations/Chat/Data/Actions tabs), Chat (pod selector, conversation list, live streaming responses via SSE), Events (full event stream), Data (sidecar file manager with inline form editor), and Build (template cards + scaffold builder).
- **Sidecar data (contacts.json)**: `share_contact` tool now reads from `contacts.json` in the pod directory instead of hardcoded/env-var-only data. `gemmapod create` silently generates a contacts.json template when the share_contact tool is enabled. Dashboard Data page provides a form editor for contacts.json fields.
- **Dashboard chat**: `ingestChatMessage()` method on PodRuntime enables HTTP-driven chat via the dashboard. `POST /api/v1/pods/:id/chat` API endpoint sends messages fire-and-forget with responses streaming via SSE.
- **System prompt update**: Business card template updated to handle the case where contact info isn't configured — the agent politely says it's not set up yet instead of inventing data.
