# @gemmapod/dartc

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

## 0.3.0

### Minor Changes

- Add A2A agent card extensions and DARTC protocol metadata

  - Add `GemmaPodDartcExtension` and `GemmaPodPodExtension` interfaces for A2A agent cards
  - Add `PodAgentCard` type with typed extensions array
  - Add `ManifestInput` interface for building agent cards from manifests
  - Add `agentCardFromManifest()` helper to construct A2A-shaped agent cards
  - Remove `model` field from `GemmaPodChatRequest` (origin selects model at runtime)
  - Add `A2ADiscoveryPayload` and `A2AAgentCard` exports

## 0.2.0

### Minor Changes

- Add unified `gemmapod` CLI with interactive `create` wizard, `run` daemon wrapper, and `rebuild` command. Refactor `@gemmapod/host` to export `startDaemon(config)` for programmatic use. Remove model names from A2A agent cards and `GemmaPodChatRequest`. Ground browser fallback model list in `gemmapod.com/api/browser-models`. Replace hardcoded HuggingFace paths with logical `tier` field in pod manifests.
