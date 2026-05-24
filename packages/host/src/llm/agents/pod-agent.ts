import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  shareContactTool,
  showProjectTool,
  packageDemoPodTool,
  buildManifestTools,
  buildUiEventTools,
} from "../tools/index.js";
import type { VerifiedPodManifest } from "../../toolRuntime.js";
import type { ToolRuntime } from "../../toolRuntime.js";
import type { SendUiEventFn } from "../tools/ui-events.js";

export interface PodAgentConfig {
  systemPrompt: string;
  model: string;
  ollamaUrl: string;
  apiKey?: string;
  manifest: VerifiedPodManifest | null;
  toolRuntime: ToolRuntime;
  sendUiEvent?: SendUiEventFn;
  /** Optional extra UI tools to register (e.g. buildCompanionTools). */
  uiTools?: Record<string, any>;
}

/**
 * Build all tool definitions for the agent from local + manifest + UI tools.
 */
export function buildAgentTools(config: PodAgentConfig): Record<string, any> {
  // Build local tools
  const localTools = {
    share_contact: shareContactTool,
    show_project: showProjectTool,
    package_demo_pod: packageDemoPodTool,
  };

  // Build manifest-signed tools
  const manifestTools = buildManifestTools(config.manifest, config.toolRuntime);

  // Build generic UI event tools (if sendUiEvent is provided)
  const genericUiTools = config.sendUiEvent ? buildUiEventTools(config.sendUiEvent) : {};

  // Merge host-provided UI tools (e.g. companion tools) with generic ones
  const uiTools = { ...genericUiTools, ...(config.uiTools ?? {}) };

  // Combine all tools
  return { ...localTools, ...manifestTools, ...uiTools };
}

/**
 * Create a language model instance from provider configuration.
 *
 * - If model contains "/" (e.g. "openai/gpt-4o"), it's split into provider/model.
 * - Otherwise it's treated as an Ollama model (backward compatible).
 * - The URL gets a "/v1" suffix appended unless it already ends with "/v1".
 */
import type { LanguageModel } from "ai";

export function createLanguageModel(model: string, baseUrl: string, apiKey?: string): LanguageModel {
  // Normalize URL
  let url = baseUrl.replace(/\/+$/, "");
  if (!url.endsWith("/v1")) {
    url += "/v1";
  }

  const providerId: string = model.includes("/") ? model.split("/")[0]! : "ollama";
  const modelId = model.includes("/") ? model.split("/").slice(1).join("/") : model;

  const provider = createOpenAICompatible({
    name: providerId,
    baseURL: url,
    apiKey,
  });

  return provider.chatModel(modelId);
}

/**
 * Hardcoded descriptions for known UI tools.
 * Maps tool name → human-readable signature + description.
 */
const UI_TOOL_DESCRIPTIONS: Record<string, string> = {
  show_presentation:
    "- show_presentation(title, body?, items?, status?) — shows a visual presentation card beside the chat",
  react_companion:
    "- react_companion(mood?, stage?, expression?, text?) — updates the 3D avatar's mood, position, expression, and speech",
  say_companion:
    "- say_companion(text) — makes the avatar speak a short line",
  set_state:
    "- set_state(mode, data) — pushes structured state (snapshot or JSON Patch delta) to the visitor's page",
  send_custom_event:
    "- send_custom_event(name, value?) — sends any custom app-specific event",
};

/** Known generic UI tool names — always included when sendUiEvent is available. */
const GENERIC_UI_TOOL_NAMES = ["show_presentation", "set_state", "send_custom_event"];

/**
 * Build the system prompt with event capabilities guide appended if UI tools are present.
 * Uses a hardcoded description map instead of instantiating tools just for name enumeration.
 */
export function buildSystemPrompt(config: PodAgentConfig): string {
  let instructions = config.systemPrompt;

  if (config.sendUiEvent) {
    // Collect tool names: generic UI tools + any extra tools registered via uiTools
    const extraNames = config.uiTools ? Object.keys(config.uiTools) : [];
    const allNames = [...GENERIC_UI_TOOL_NAMES, ...extraNames];
    const seen = new Set<string>();
    const toolDescriptions = allNames
      .filter((name) => !seen.has(name) && seen.add(name))
      .map((name) => UI_TOOL_DESCRIPTIONS[name] ?? `- ${name} — custom UI tool`)
      .join("\n");

    const eventGuide = `\n\n---\nEvent Capabilities: You can enrich the visitor experience by calling these tools:\n${toolDescriptions}\nUse these tools proactively to make responses feel alive and interactive.`;
    instructions = instructions + eventGuide;
  }

  return instructions;
}

