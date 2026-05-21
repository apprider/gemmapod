#!/usr/bin/env node
// gemmapod-origin: thin shim around Supervisor.
//
// The bus, conversations, state store, registry, discovery file, and the
// HTTP server are all owned by Supervisor (see ./supervisor.ts). This file
// is preserved as the `gemmapod-origin` bin entrypoint:
//   - `startDaemon()` for callers that already construct a config
//   - `bootstrapInteractive()` for the `gemmapod-origin` CLI (enquirer
//     wizard); it just confirms Ollama reachability and boots a Supervisor.
//
// The transitional dashboard bridge that mirrored runtime events into a
// legacy DashboardState is gone. The bundled vanilla dashboard is now
// served by Supervisor's HTTP server and will be patched to consume
// /api/v1/* in Phase A9.

import enquirer from "enquirer";
import { Supervisor } from "./supervisor.js";

export interface DaemonConfig {
  ollamaUrl: string;
  /** Optional pod directory to register immediately on boot. */
  podDir?: string;
  // The following fields are retained for backward compatibility with
  // callers from prior phases. They are no longer consulted by the
  // shim — pod identity and signal URL come from pod.toml when a pod
  // is added via Supervisor.addPodFromDir().
  podId?: string;
  signalUrl?: string;
  model?: string;
  ownerPubkey?: string;
  contactJson?: string;
  dbPath?: string;
  runningPodDir?: string;
}

export async function startDaemon(config: DaemonConfig): Promise<{ shutdown: () => Promise<void> }> {
  if (config.ownerPubkey) process.env.OWNER_PUBKEY = config.ownerPubkey;
  if (config.contactJson) process.env.GEMMAPOD_CONTACT_JSON = config.contactJson;

  const supervisor = new Supervisor({ ollamaUrl: config.ollamaUrl });
  await supervisor.start();
  const podDir = config.podDir ?? config.runningPodDir;
  if (podDir) {
    try {
      const podId = await supervisor.addPodFromDir(podDir);
      console.log(`[origin] registered pod ${podId} from ${podDir}`);
    } catch (e) {
      console.warn(`[origin] failed to register pod from ${podDir}: ${(e as Error).message}`);
    }
  }
  console.log(`[origin] dashboard at http://localhost:${supervisor.port()}`);
  return { shutdown: () => supervisor.shutdown() };
}

async function bootstrapInteractive(): Promise<void> {
  const ollamaUrl = process.env.OLLAMA_URL ?? "http://localhost:11434";
  console.log(`[origin] checking Ollama at ${ollamaUrl}...`);
  try {
    const res = await fetch(`${ollamaUrl}/api/tags`);
    const data = (await res.json()) as { models: Array<{ name: string }> };
    const models = data.models.map((m) => m.name);
    if (models.length === 0) {
      console.warn("[origin] no models found in Ollama. Please run 'ollama pull gemma4:e4b' first.");
      process.exit(1);
    }
    // Sanity-only: we no longer pass a model into startDaemon. Pod-level
    // model selection comes from each pod.toml registered via Supervisor.
    const modelPrompt = new (enquirer as any).Select({
      name: "model",
      message: "Confirm Ollama models available (informational):",
      choices: models,
    });
    const selectedModel = (await modelPrompt.run()) as string;
    console.log(`[origin] models OK (selected ${selectedModel} for display)`);

    let podDir = process.env.POD_DIR ?? "";
    if (!podDir) {
      const input = new (enquirer as any).Input({
        message: "Optional path to pod directory (containing pod.toml). Leave blank for none:",
        initial: "",
      });
      podDir = ((await input.run()) as string).trim();
    }

    await startDaemon({ ollamaUrl, podDir: podDir || undefined });
  } catch (e) {
    console.error(`[origin] failed to reach Ollama:`, e);
    process.exit(1);
  }
}

// Run interactively when executed as main script (preserves gemmapod-origin bin behavior)
const _isMain = process.argv[1]?.endsWith("/daemon.js") || process.argv[1]?.endsWith("/daemon.ts");
if (_isMain) {
  bootstrapInteractive().catch((e) => {
    console.error("[origin]", e);
    process.exit(1);
  });
}
