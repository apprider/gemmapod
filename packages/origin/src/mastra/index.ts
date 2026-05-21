import { Mastra } from "@mastra/core/mastra";
import { createPodAgent, type PodAgentConfig } from "./agents/pod-agent.js";
import type { SendUiEventFn } from "./tools/ui-events.js";

export interface MastraOriginConfig {
  ollamaUrl: string;
  model: string;
  systemPrompt: string;
  manifest: PodAgentConfig["manifest"];
  toolRuntime: PodAgentConfig["toolRuntime"];
  sendUiEvent?: SendUiEventFn;
  /** Optional extra UI tools to register (e.g. buildCompanionTools). */
  uiTools?: Record<string, any>;
}

// One Mastra per chat — caching across calls would bake the first call's
// sendUiEvent/manifest/tools into every subsequent chat (cross-peer +
// cross-pod leak). Constructing fresh is cheap (Mastra is a thin wrapper).
export function createMastra(config: MastraOriginConfig): Mastra {
  const agent = createPodAgent({
    systemPrompt: config.systemPrompt,
    model: config.model,
    ollamaUrl: config.ollamaUrl,
    manifest: config.manifest,
    toolRuntime: config.toolRuntime,
    sendUiEvent: config.sendUiEvent,
    uiTools: config.uiTools,
  });

  return new Mastra({
    agents: { "gemmapod-agent": agent },
  });
}
