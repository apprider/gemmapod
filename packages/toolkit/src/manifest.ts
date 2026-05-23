// pod.toml schema mirror. Keys here use the snake_case field names that the
// Rust Manifest struct expects on the wire — TOML's idiomatic style anyway.
//
// The CLI converts a parsed TOML file into this shape, then hands it to the
// WASM signer. The signer's CBOR output is what the browser shim verifies
// and then projects into the camelCase PodConfig shape used by the UI.

export interface Manifest {
  v: number;
  id: string;
  name: string;
  persona: string;
  system_prompt: string;
  model?: string;
  owner_pubkey: string;
  transport: TransportSpec;
  tools: ToolSpec[];
  events?: PodEventsConfig;
}

export interface TransportSpec {
  preferred: string[];
  dartc?: { signal_url: string; pod_id: string };
  /** @deprecated legacy key — kept for back-compat in the in-memory shape. */
  webrtc?: { signal_url: string; pod_id: string };
  direct?: { base_url: string };
  fallback?: { tier?: string };
}

export interface ToolSpec {
  name: string;
  description: string;
}

export interface PodEventConfig {
  name: string;
  value?: unknown;
}

export interface PodEventsConfig {
  on_run_started?: PodEventConfig[];
  on_run_finished?: PodEventConfig[];
  enable_tools?: string[];
}

interface RawPodToml {
  name?: string;
  id?: string;
  persona?: string;
  system_prompt?: string;
  model?: string;
  owner_pubkey?: string;
  transport?: {
    preferred?: string[];
    dartc?: { signal_url?: string; pod_id?: string };
    /** @deprecated legacy key — read as fallback. */
    webrtc?: { signal_url?: string; pod_id?: string };
    direct?: { base_url?: string };
    fallback?: { tier?: string };
  };
  tools?: Array<{ name?: string; description?: string }>;
  events?: PodEventsConfig;
}

export function fromToml(raw: RawPodToml, ownerPubkeyHex: string): Manifest {
  if (!raw.name) throw new Error("pod.toml: missing 'name'");
  if (!raw.system_prompt) throw new Error("pod.toml: missing 'system_prompt'");
  const transport: TransportSpec = {
    preferred: raw.transport?.preferred ?? ["dartc", "fallback"],
  };
  const rawDartc = raw.transport?.dartc ?? raw.transport?.webrtc;
  if (rawDartc) {
    if (!rawDartc.signal_url || !rawDartc.pod_id) {
      throw new Error("pod.toml [transport.dartc] requires signal_url and pod_id");
    }
    transport.dartc = {
      signal_url: rawDartc.signal_url,
      pod_id: rawDartc.pod_id,
    };
  }
  if (raw.transport?.direct) {
    if (!raw.transport.direct.base_url) {
      throw new Error("pod.toml [transport.direct] requires base_url");
    }
    transport.direct = { base_url: raw.transport.direct.base_url };
  }
  if (raw.transport?.fallback) {
    transport.fallback = raw.transport.fallback.tier
      ? { tier: raw.transport.fallback.tier }
      : {};
  }
  return {
    v: 1,
    id: raw.id ?? raw.name,
    name: raw.name,
    persona: raw.persona ?? "",
    system_prompt: raw.system_prompt,
    model: raw.model,
    owner_pubkey: ownerPubkeyHex,
    transport,
    tools: (raw.tools ?? []).map((t) => {
      if (!t.name || !t.description) {
        throw new Error("pod.toml [[tools]] entries require name and description");
      }
      return { name: t.name, description: t.description };
    }),
    ...(raw.events ? { events: raw.events } : {}),
  };
}
