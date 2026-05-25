import path from "node:path";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { select, intro, log, outro, isCancel, cancel } from "@clack/prompts";
import { findLiveHost } from "../lib/discovery.js";
import { HostClient } from "../lib/hostClient.js";
import { resolveProviderNonInteractive, selectProvider } from "../lib/providerSelect.js";
import { resolveAgent, touchAgent, listAgents, type SavedAgent } from "../lib/agentRegistry.js";
import { readPodConfig } from "../lib/modelSelect.js";

export interface RunOptions {
  podPathOrToml?: string;
  port?: number;
  once?: boolean;
  model?: string;
  providerUrl?: string;
  apiKey?: string;
  detach?: boolean;
}

function envPort(): number | undefined {
  const raw = process.env.GEMMAPOD_PORT;
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Resolve the pod directory from user input.
 * Tries in order:
 *   1. Direct path to pod.toml or directory
 *   2. Name/slug lookup in saved agents
 *   3. Interactive picker from saved agents
 *   4. Fallback to treating as path
 */
async function resolvePodInput(input?: string): Promise<string> {
  // If input is provided, try to resolve it
  if (input) {
    // First try as a known agent name/slug
    const agent = resolveAgent(input);
    if (agent) {
      touchAgent(agent.slug);
      return agent.dir;
    }

    // Then try as a path
    const resolved = path.resolve(input);
    if (existsSync(path.join(resolved, "pod.toml"))) return resolved;
    if (existsSync(resolved) && resolved.endsWith(".toml"))
      return path.dirname(resolved);

    // If path doesn't exist, error
    console.error(`No agent or pod found matching "${input}".`);
    console.error(`Use \`gemmapod ls\` to see saved agents.`);
    process.exit(1);
  }

  // No input — interactive picker from saved agents
  const agents = listAgents();
  if (agents.length === 0) {
    console.error("No saved agents found.");
    console.error("Create one with `gemmapod create` or link one with `gemmapod link <dir>`.");
    process.exit(1);
  }

  if (agents.length === 1) {
    const agent = agents[0]!;
    touchAgent(agent.slug);
    log.info(`Running saved agent: ${agent.name} (${agent.model})`);
    return agent.dir;
  }

  const picked = await select({
    message: "Which agent would you like to run?",
    options: agents.map((a) => ({
      value: a.slug,
      label: a.name,
      hint: `${a.provider} / ${a.model}`,
    })),
  });

  if (isCancel(picked)) { cancel("Cancelled."); process.exit(0); }

  const agent = resolveAgent(picked as string);
  if (!agent) {
    cancel("Agent not found.");
    process.exit(1);
  }
  touchAgent(agent.slug);
  return agent.dir;
}

export async function runCommand(opts: RunOptions): Promise<void> {
  intro("gemmapod run");
  const podDir = await resolvePodInput(opts.podPathOrToml);

  // Read model configuration from pod.toml if it exists
  const podConfig = await readPodConfig(podDir);

  // Resolve provider/model — interactive in TTY, non-interactive in CI, or if model/provider is explicitly specified (in CLI or pod.toml)
  const isExplicit = !!(opts.model || opts.providerUrl || opts.apiKey || podConfig.model);
  const provider = isExplicit || !process.stdout.isTTY
    ? resolveProviderNonInteractive({
        podModel: opts.model ?? podConfig.model,
        providerUrl: opts.providerUrl ?? podConfig.providerUrl,
        apiKey: opts.apiKey,
      })
    : await selectProvider({});
  const model = opts.model ?? podConfig.model ?? provider.model;

  const existing = await findLiveHost();
  if (existing) {
    const client = new HostClient(existing);
    const { podId } = await client.addPod(podDir, { model });
    log.success(`pod ${podId} added — model: ${model ?? "from pod.toml"}`);
    log.info(`dashboard: http://localhost:${existing.port}`);
    outro(`added to existing host (pid ${existing.pid})`);
    if (opts.once) {
      await assertSignalConnected(client, podId, 10_000);
    }
    return;
  }

  // Handle detached background daemon mode
  if (opts.detach) {
    const effectivePort = opts.port ?? envPort();
    
    // Spawn detached host
    const args = [process.argv[1]!, "start", "--empty"];
    if (effectivePort) args.push("--port", String(effectivePort));
    const providerUrl = opts.providerUrl ?? provider.providerUrl;
    if (providerUrl) {
      args.push("--provider-url", providerUrl);
    }
    const apiKey = opts.apiKey ?? provider.apiKey;
    if (apiKey) {
      args.push("--api-key", apiKey);
    }
    
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore" });
    child.unref();
    
    log.info(`Spawning host in background (pid ${child.pid})...`);
    
    // Wait for the host to become live
    const liveHost = await waitForLiveHost(10_000);
    if (!liveHost) {
      console.error("Failed to start detached host process.");
      process.exit(1);
    }
    
    // Add the pod to it
    const client = new HostClient(liveHost);
    const { podId } = await client.addPod(podDir, { model });
    
    log.success(`pod ${podId} started in background (detached) — model: ${model ?? "from pod.toml"}`);
    log.info(`dashboard: http://localhost:${liveHost.port}`);
    outro(`host running in background (pid ${liveHost.pid})`);
    return;
  }

  const { Host } = await import("@gemmapod/host/host");
  const effectivePort = opts.port ?? envPort();
  const host = new Host({
    port: effectivePort,
    ollamaUrl: opts.providerUrl ?? provider?.providerUrl ?? process.env.GEMMAPOD_PROVIDER_URL,
    apiKey: opts.apiKey ?? provider?.apiKey ?? process.env.GEMMAPOD_API_KEY,
  });
  await host.start();
  await host.addPodFromDir(podDir, { model });
  log.success(`pod started — model: ${model ?? "from pod.toml"}`);
  log.info(`dashboard: http://localhost:${host.port()}`);
  if (opts.once) {
    await assertSignalConnectedDirect(host, podDir, 10_000);
    log.success("signal connected — exiting (--once)");
    await host.shutdown();
    return;
  }
  log.info("Ctrl-C to stop the host and all pods.");
  await new Promise<void>(() => {});
}

async function waitForLiveHost(timeoutMs: number): Promise<ReturnType<typeof findLiveHost>> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const host = await findLiveHost();
    if (host) return host;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return null;
}

async function assertSignalConnected(client: HostClient, podId: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pods = await client.listPods();
    const p = pods.find((x) => x.id === podId);
    if (p && (p as { signalState?: string }).signalState === "open") return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`pod ${podId} signal did not connect within ${timeoutMs / 1000}s`);
}

async function assertSignalConnectedDirect(
  sup: import("@gemmapod/host/host").Host,
  podDir: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pod = sup.registry.list().find((p) => p.podDir === path.resolve(podDir));
    if (pod && (pod as { signalState?: string }).signalState === "open") return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`signal did not connect within ${timeoutMs / 1000}s`);
}

function resolvePodDir(input: string): string {
  if (input.endsWith("pod.toml")) return path.dirname(path.resolve(input));
  return path.resolve(input);
}

/** @deprecated Use runCommand instead. Kept for backward compatibility. */
export async function cmdRun(dirOrToml: string, _opts: { model?: string; dashboard?: boolean } = {}): Promise<void> {
  return runCommand({ podPathOrToml: dirOrToml });
}
