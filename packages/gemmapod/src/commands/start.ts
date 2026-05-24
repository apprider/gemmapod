import { existsSync } from "node:fs";
import path from "node:path";
import { select, intro, isCancel, cancel, log } from "@clack/prompts";
import { findLiveHost } from "../lib/discovery.js";
import { resolveAgent, listAgents } from "../lib/agentRegistry.js";
import { spawn } from "node:child_process";

export interface StartOptions {
  detach?: boolean;
  resume?: boolean;
  headless?: boolean;
  empty?: boolean;
  uiDir?: string;
  port?: number;
  providerUrl?: string;
  apiKey?: string;
}

function envPort(): number | undefined {
  const raw = process.env.GEMMAPOD_PORT;
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

export async function startCommand(opts: StartOptions): Promise<void> {
  intro("gemmapod start");
  const existing = await findLiveHost();
  if (existing) {
    console.log(`host already running at http://localhost:${existing.port} (pid ${existing.pid})`);

    // Show running pods and suggest how to add more
    const { HostClient } = await import("../lib/hostClient.js");
    const client = new HostClient(existing);
    const pods = await client.listPods().catch(() => []);
    if (pods.length > 0) {
      console.log(`\n  ${pods.length} pod(s) running. Use \`gemmapod run\` to add more.`);
    }
    return;
  }

  // Determine which agent to run (skip interactive picker in detach mode —
  // the detached child can't render prompts).
  let agentDir: string | undefined;
  if (!opts.empty && !opts.detach) {
    const agents = listAgents();
    if (agents.length === 0) {
      log.info("No saved agents. Starting empty host...");
    } else if (agents.length === 1) {
      const solo = agents[0]!;
      agentDir = solo.dir;
      log.info(`Starting host with "${solo.name}"...`);
    } else {
      const picked = await select({
        message: "Which agent would you like to run? (Esc to start empty)",
        options: [
          { value: "__empty__", label: "Start empty (no agents)", hint: "Add agents later with gemmapod run" },
          ...agents.map((a) => ({
            value: a.slug,
            label: a.name,
            hint: `${a.provider} / ${a.model}`,
          })),
        ],
      });

      if (isCancel(picked) || picked === "__empty__") {
        agentDir = undefined;
        log.info("Starting empty host...");
      } else {
        const agent = resolveAgent(picked as string);
        if (agent) agentDir = agent.dir;
      }
    }
  }

  const { Host } = await import("@gemmapod/host/host");
  const effectivePort = opts.port ?? envPort();

  if (opts.detach) {
    const args = [process.argv[1]!, "start", "--empty"];
    if (opts.resume) args.push("--resume");
    if (opts.headless) args.push("--headless");
    if (effectivePort) args.push("--port", String(effectivePort));
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore" });
    child.unref();
    console.log(`host starting (detached, pid ${child.pid}).`);
    console.log(`Use 'gemmapod status' to check, then 'gemmapod run' to start an agent.`);
    return;
  }

  const host = new Host({
    headless: opts.headless,
    uiDir: opts.uiDir,
    port: effectivePort,
    ollamaUrl: opts.providerUrl ?? process.env.GEMMAPOD_PROVIDER_URL,
    apiKey: opts.apiKey ?? process.env.GEMMAPOD_API_KEY,
  });
  await host.start();

  if (opts.resume) {
    const resumed = await host.resumeFromStateFile();
    if (resumed.length > 0) {
      console.log(`resumed ${resumed.length} pod(s): ${resumed.join(", ")}`);
    }
  }

  if (agentDir) {
    try {
      const podId = await host.addPodFromDir(agentDir);
      console.log(`pod ${podId} started.`);
    } catch (e) {
      console.warn(`failed to start agent: ${(e as Error).message}`);
    }
  }

  console.log(`host running at http://localhost:${host.port()}. Ctrl-C to stop.`);
  await new Promise<void>(() => {});
}
