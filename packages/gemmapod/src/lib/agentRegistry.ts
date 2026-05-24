import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const DEFAULT_PATH = join(homedir(), ".gemmapod", "agents.json");

export interface SavedAgent {
  name: string;
  slug: string;
  dir: string;
  provider: string;
  providerUrl: string;
  model: string;
  hasApiKey: boolean;
  addedAt: number;
  lastRunAt: number;
}

export interface AgentRegistryState {
  version: 1;
  agents: SavedAgent[];
}

function ensureDir(): void {
  mkdirSync(dirname(DEFAULT_PATH), { recursive: true });
}

export function loadAgents(): AgentRegistryState {
  if (!existsSync(DEFAULT_PATH)) return { version: 1, agents: [] };
  try {
    const raw = JSON.parse(readFileSync(DEFAULT_PATH, "utf8")) as AgentRegistryState;
    if (raw?.version !== 1 || !Array.isArray(raw.agents)) return { version: 1, agents: [] };
    return raw;
  } catch {
    return { version: 1, agents: [] };
  }
}

export function saveAgents(state: AgentRegistryState): void {
  ensureDir();
  writeFileSync(DEFAULT_PATH, JSON.stringify(state, null, 2), { mode: 0o600 });
}

export function addAgent(agent: SavedAgent): void {
  const state = loadAgents();
  const idx = state.agents.findIndex((a) => a.slug === agent.slug);
  if (idx >= 0) {
    state.agents[idx] = agent;
  } else {
    state.agents.push(agent);
  }
  saveAgents(state);
}

export function removeAgent(slug: string): boolean {
  const state = loadAgents();
  const idx = state.agents.findIndex((a) => a.slug === slug);
  if (idx < 0) return false;
  state.agents.splice(idx, 1);
  saveAgents(state);
  return true;
}

export function resolveAgent(nameOrSlug: string): SavedAgent | null {
  const state = loadAgents();
  return (
    state.agents.find((a) => a.slug === nameOrSlug) ??
    state.agents.find((a) => a.name === nameOrSlug) ??
    state.agents.find((a) => a.dir === nameOrSlug) ??
    state.agents.find((a) => a.dir.endsWith(nameOrSlug)) ??
    null
  );
}

export function touchAgent(slug: string): void {
  const state = loadAgents();
  const agent = state.agents.find((a) => a.slug === slug);
  if (agent) {
    agent.lastRunAt = Date.now();
    saveAgents(state);
  }
}

export function listAgents(): SavedAgent[] {
  return loadAgents().agents;
}

/** Print a formatted table of saved agents to stdout. */
export function printAgentsTable(): void {
  const agents = listAgents();
  if (agents.length === 0) {
    console.log("No saved agents. Create one with `gemmapod create` or link one with `gemmapod link <dir>`.");
    return;
  }
  console.log("");
  console.log("  AGENT                PROVIDER    MODEL                DIR");
  for (const a of agents) {
    const providerTag = a.provider === "ollama" ? "ollama" : "custom";
    console.log(`  ${a.name.padEnd(20)} ${providerTag.padEnd(10)} ${a.model.padEnd(20)} ${a.dir}`);
  }
  console.log("");
  console.log(`  ${agents.length} agent(s) saved. Use \`gemmapod run <name>\` to start one.`);
}
