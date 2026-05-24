import path from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parse as parseToml } from "smol-toml";
import { intro, outro, cancel, isCancel } from "@clack/prompts";
import { addAgent, removeAgent, resolveAgent } from "../lib/agentRegistry.js";

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "my-pod";
}

export async function linkCommand(dir: string): Promise<void> {
  intro("gemmapod link");
  const resolved = path.resolve(dir);
  const tomlPath = path.join(resolved, "pod.toml");

  if (!existsSync(tomlPath)) {
    cancel(`No pod.toml found in ${resolved}`);
    process.exit(1);
  }

  try {
    const raw = parseToml(await readFile(tomlPath, "utf8")) as {
      name?: string;
      id?: string;
      model?: string;
      llm?: { provider?: string; provider_url?: string; model?: string };
      transport?: { dartc?: { pod_id?: string } };
    };

    const name = raw.name ?? path.basename(resolved);
    const slug = raw.transport?.dartc?.pod_id ?? raw.id ?? toSlug(name);
    const llm = raw.llm;

    addAgent({
      name,
      slug,
      dir: resolved,
      provider: llm?.provider ?? "ollama",
      providerUrl: llm?.provider_url ?? "http://localhost:11434",
      model: llm?.model ?? raw.model ?? "gemma4:e4b",
      hasApiKey: false,
      addedAt: Date.now(),
      lastRunAt: 0,
    });

    outro(`Linked "${name}" (${slug}) from ${resolved}`);
  } catch (e) {
    cancel((e as Error).message);
    process.exit(1);
  }
}

export async function unlinkCommand(nameOrSlug: string): Promise<void> {
  intro("gemmapod unlink");
  const agent = resolveAgent(nameOrSlug);
  if (!agent) {
    cancel(`No saved agent matching "${nameOrSlug}". Use \`gemmapod ls\` to see saved agents.`);
    process.exit(1);
  }

  removeAgent(agent.slug);
  outro(`Removed "${agent.name}" from saved agents. Files at ${agent.dir} are untouched.`);
}


