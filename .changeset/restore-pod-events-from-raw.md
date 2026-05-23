---
"@gemmapod/host": patch
---

Restore `podEventsFromRaw` helper lost during `origin` → `host` package rename. The function safely unwraps raw manifest event configs so that lifecycle hooks (`on_run_started`, `on_run_finished`) surface properly during agent chat runs.
