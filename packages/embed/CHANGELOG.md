# @gemmapod/embed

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

## 0.3.1

### Patch Changes

- Rebuild WASM and shim distribution artifacts.

## 0.3.0

### Minor Changes

- Update for optional model and fallback tier

  - Update `RawManifest` and `PodConfig` types for optional `model` field
  - Update `FallbackTransport` to use `tier` instead of `model`
  - Add `fetchBrowserModels()` for dynamic model discovery
  - Move `@huggingface/transformers` and `preact` to devDependencies
  - Update boot.ts and attachBrowserFallbackPrepare.ts for new manifest shape
