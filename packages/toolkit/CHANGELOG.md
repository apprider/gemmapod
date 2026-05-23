# @gemmapod/toolkit

## 0.3.0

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
  - @gemmapod/shim@0.4.0

## 0.2.1

### Patch Changes

- Updated dependencies []:
  - @gemmapod/core@0.3.1
  - @gemmapod/shim@0.3.1

## 0.2.0

### Minor Changes

- New CLI package and pack updates for v0.2

  - Add `gemmapod` CLI package with `create`, `build`, `run`, `doctor` commands
  - Update `@gemmapod/toolkit` to use `tier` instead of `model` in fallback transport
  - Update default signal URL to `https://signal.gemmapod.com/signal`
  - Update doctor validation for new manifest shape

### Patch Changes

- Updated dependencies []:
  - @gemmapod/core@0.3.0
  - @gemmapod/shim@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies []:
  - @gemmapod/shim@0.2.0
