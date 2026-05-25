# @gemmapod/signal

## 0.2.1

### Patch Changes

- Add version flag (`-v`, `--version`) to both `gemmapod` and `gemmapod-signal` CLIs to easily check the installed package version.

## 0.2.0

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

- Updated dependencies
  - @gemmapod/core@0.5.0

## 0.1.3

### Patch Changes

- Updated dependencies []:
  - @gemmapod/core@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies []:
  - @gemmapod/core@0.3.1

## 0.1.1

### Patch Changes

- Updated dependencies []:
  - @gemmapod/core@0.3.0
