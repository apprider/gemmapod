# @gemmapod/core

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

- Make model optional in manifest and update fallback spec

  - Change `Manifest.model` from `String` to `Option<String>`
  - Change `FallbackSpec.model` to `FallbackSpec.tier: Option<String>`
  - Add `Default` derive to `FallbackSpec`
  - Update serde attributes for optional fields
