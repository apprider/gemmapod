import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { select } from "@clack/prompts";

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const DEFAULT_MODEL = "gemma4:e4b";

export async function readPodModel(podDir: string): Promise<string> {
  try {
    const raw = (await readFile(path.join(podDir, "pod.toml"), "utf8")) || "";
    const parsed = parseToml(raw) as { model?: string };
    return parsed.model ?? DEFAULT_MODEL;
  } catch {
    return DEFAULT_MODEL;
  }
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

/**
 * Returns the model to run with. Resolution:
 *   1. explicit `cliModel` (--model flag) → used as-is, no prompt
 *   2. stdin is a TTY AND Ollama lists ≥1 model → interactive picker,
 *      pre-selecting whatever pod.toml says (or the first model if pod.toml
 *      doesn't list one Ollama has)
 *   3. otherwise → pod.toml's model (or DEFAULT_MODEL)
 */
export async function resolveModel(podDir: string, cliModel?: string): Promise<string> {
  if (cliModel) return cliModel;
  const podModel = await readPodModel(podDir);
  if (!process.stdin.isTTY) return podModel;
  const models = await listOllamaModels();
  if (models.length === 0) return podModel;
  const preselect = models.includes(podModel) ? podModel : models[0];
  const picked = await select<string>({
    message: "Choose an Ollama model for this pod",
    options: models.map((m) => ({ value: m, label: m === podModel ? `${m}  (pod.toml default)` : m })),
    initialValue: preselect,
  });
  if (typeof picked !== "string") return podModel;
  return picked;
}
