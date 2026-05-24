import path from "node:path";
import { findLiveHost } from "../lib/discovery.js";
import { HostClient } from "../lib/hostClient.js";
import { resolveModel } from "../lib/modelSelect.js";
import { intro, log, outro } from "@clack/prompts";

export interface RunOptions {
  podPathOrToml: string;
  port?: number;
  once?: boolean;
  model?: string;
  providerUrl?: string;
  apiKey?: string;
}

function envPort(): number | undefined {
  const raw = process.env.GEMMAPOD_PORT;
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

export async function runCommand(opts: RunOptions): Promise<void> {
  intro("gemmapod run");
  const podDir = resolvePodDir(opts.podPathOrToml);
  const model = await resolveModel(podDir, opts.model);
  const existing = await findLiveHost();
  if (existing) {
    const client = new HostClient(existing);
    const { podId } = await client.addPod(podDir, { model });
    log.success(`pod ${podId} added — model: ${model}`);
    log.info(`dashboard: http://localhost:${existing.port}`);
    outro(`added to existing host (pid ${existing.pid})`);
    if (opts.once) {
      await assertSignalConnected(client, podId, 10_000);
    }
    return;
  }
  const { Host } = await import("@gemmapod/host/host");
  const effectivePort = opts.port ?? envPort();    
  const host = new Host({
      port: effectivePort,
      ollamaUrl: opts.providerUrl ?? process.env.GEMMAPOD_PROVIDER_URL,
      apiKey: opts.apiKey ?? process.env.GEMMAPOD_API_KEY,
    });
  await host.start();
  await host.addPodFromDir(podDir, { model });
  log.success(`pod started — model: ${model}`);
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

/** @deprecated Use runCommand instead. Kept for create.ts compatibility. */
export async function cmdRun(dirOrToml: string, _opts: { model?: string; dashboard?: boolean } = {}): Promise<void> {
  return runCommand({ podPathOrToml: dirOrToml });
}
