# gemmapod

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
  - @gemmapod/host@0.4.0
  - @gemmapod/shim@0.4.0

## 0.3.1

### Patch Changes

- Bump internal dependencies to latest patch versions.

## 0.3.0

### Minor Changes

- New CLI package and pack updates for v0.2

  - Add `gemmapod` CLI package with `create`, `build`, `run`, `doctor` commands
  - Update `@gemmapod/toolkit` to use `tier` instead of `model` in fallback transport
  - Update default signal URL to `https://signal.gemmapod.com/signal`
  - Update doctor validation for new manifest shape

### Patch Changes

- Updated dependencies []:
  - @gemmapod/core@0.3.0
  - @gemmapod/host@0.3.0
  - @gemmapod/shim@0.3.0

## 0.2.0

### Minor Changes

- Add unified `gemmapod` CLI with interactive `create` wizard, `run` daemon wrapper, and `rebuild` command. Refactor `@gemmapod/host` to export `startDaemon(config)` for programmatic use. Remove model names from A2A agent cards and `GemmaPodChatRequest`. Ground browser fallback model list in `gemmapod.com/api/browser-models`. Replace hardcoded HuggingFace paths with logical `tier` field in pod manifests.

### Patch Changes

- Updated dependencies []:
  - @gemmapod/shim@0.2.0
  - @gemmapod/host@0.2.0
