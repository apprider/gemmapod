import type { PodConfig, Transport } from "../types";
import { DirectTransport } from "./direct";
import { DartcTransport, type DartcConnectObserver } from "./dartc";
import { FallbackTransport } from "./fallback";

export { FallbackTransport, FALLBACK_MODELS, fetchBrowserModels } from "./fallback";
export type { CacheInfo, FallbackState, PrepareProgress, FallbackModelOption } from "./fallback";

export interface SelectResult {
  transport: Transport;
  /** Errors collected from transports that were tried and rejected. Useful
   * for diagnostics shown in the chat UI's transport badge. */
  trace: string[];
}

export interface SelectTransportOptions {
  onDartcEvent?: DartcConnectObserver;
}

// Tries DARTC (WebRTC-based), then the in-browser fallback (returned unprepared — the host
// must call `prepare()` on user click), then direct HTTP as the last resort
// (mostly for local dev where the visitor is on the same LAN as Ollama).
export async function selectTransport(
  config: PodConfig,
  options: SelectTransportOptions = {},
): Promise<SelectResult> {
  const trace: string[] = [];

  const dartc = config.transport.dartc ?? config.transport.webrtc;
  if (dartc) {
    try {
      const t = new DartcTransport(
        dartc.signalUrl,
        dartc.podId,
        config.conversationId,
        config.signedManifestB64,
        options.onDartcEvent,
      );
      await waitOpened(t);
      return { transport: t, trace };
    } catch (e) {
      trace.push(`dartc: ${(e as Error).message}`);
    }
  }

  if (config.transport.fallback && FallbackTransport.supportsWebGPU()) {
    return {
      transport: new FallbackTransport(),
      trace,
    };
  } else if (config.transport.fallback) {
    trace.push("fallback: WebGPU unavailable");
  }

  if (config.transport.direct) {
    return { transport: new DirectTransport(config.transport.direct.baseUrl), trace };
  }

  throw new Error(`no transport available — ${trace.join("; ") || "none configured"}`);
}

async function waitOpened(t: DartcTransport): Promise<void> {
  const opened = (t as unknown as { opened: Promise<void> }).opened;
  await opened;
}
