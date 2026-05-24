import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseToml } from "smol-toml";

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const DEFAULT_MODEL = "gemma4:e4b";

export interface PodTomlConfig {
  model?: string;
  provider?: string;
  providerUrl?: string;
}

export async function readPodConfig(podDir: string): Promise<PodTomlConfig> {
  try {
    const raw = (await readFile(path.join(podDir, "pod.toml"), "utf8")) || "";
    const parsed = parseToml(raw) as {
      model?: string;
      llm?: { provider?: string; provider_url?: string; model?: string };
    };

    // Prefer [llm] section, fall back to top-level model
    if (parsed.llm) {
      return {
        model: parsed.llm.model ?? parsed.model ?? DEFAULT_MODEL,
        provider: parsed.llm.provider,
        providerUrl: parsed.llm.provider_url,
      };
    }

    return {
      model: parsed.model ?? DEFAULT_MODEL,
    };
  } catch {
    return { model: DEFAULT_MODEL };
  }
}

export async function readPodModel(podDir: string): Promise<string> {
  const config = await readPodConfig(podDir);
  return config.model ?? DEFAULT_MODEL;
}

export async function listOllamaModels(): Promise<string[]> {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return [];
    const data = (await r.json()) as { models?: Array<{ name: string }> };
    return (data.models ?? []).map((m) => m.name);
  } catch {
    return [];
  }
}
