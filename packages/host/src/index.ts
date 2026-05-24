// @gemmapod/host package entry.
//
// Exports the Host class (via ./host) and a convenience `startDaemon()`
// helper for callers that just want to spin up a Host, optionally
// register a pod, and get a shutdown handle back.
//
// The unified `gemmapod` CLI uses the Host class directly via the
// `@gemmapod/host/host` subpath; this default export is for programmatic
// embedders and tests.

import { Host } from "./host.js";

export { Host } from "./host.js";
export type { HostConfig } from "./host.js";
export type { DiscoveryRecord } from "./discovery.js";

// LLM agent utilities (Vercel AI SDK helpers)
export {
  createLanguageModel,
  buildAgentTools,
  buildSystemPrompt,
} from "./llm/index.js";
export type { PodAgentConfig } from "./llm/index.js";

// Tool builders
export { buildCompanionTools, buildUiEventTools } from "./llm/tools/index.js";
export type { SendUiEventFn } from "./llm/tools/ui-events.js";

export interface DaemonConfig {
  ollamaUrl: string;
  /** Optional pod directory to register immediately on boot. */
  podDir?: string;
  /** Optional explicit port; default tries 57447..57456. */
  port?: number;
  // Retained for backward compatibility with prior phases.
  ownerPubkey?: string;
  contactJson?: string;
}

export async function startDaemon(config: DaemonConfig): Promise<{ shutdown: () => Promise<void> }> {
  if (config.ownerPubkey) process.env.OWNER_PUBKEY = config.ownerPubkey;
  if (config.contactJson) process.env.GEMMAPOD_CONTACT_JSON = config.contactJson;

  const host = new Host({ ollamaUrl: config.ollamaUrl, port: config.port });
  await host.start();
  if (config.podDir) {
    try {
      const podId = await host.addPodFromDir(config.podDir);
      console.log(`[host] registered pod ${podId} from ${config.podDir}`);
    } catch (e) {
      console.warn(`[host] failed to register pod from ${config.podDir}: ${(e as Error).message}`);
    }
  }
  console.log(`[host] dashboard at http://localhost:${host.port()}`);
  return { shutdown: () => host.shutdown() };
}
