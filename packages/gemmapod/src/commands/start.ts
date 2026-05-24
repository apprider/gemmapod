import { findLiveHost } from "../lib/discovery.js";
import { spawn } from "node:child_process";

export interface StartOptions {
  detach?: boolean;
  resume?: boolean;
  headless?: boolean;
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
  const existing = await findLiveHost();
  if (existing) {
    console.log(`host already running at http://localhost:${existing.port} (pid ${existing.pid})`);
    return;
  }
  const { Host } = await import("@gemmapod/host/host");
  const effectivePort = opts.port ?? envPort();
  if (opts.detach) {
    const args = [process.argv[1]!, "start"];
    if (opts.resume) args.push("--resume");
    if (opts.headless) args.push("--headless");
    if (effectivePort) args.push("--port", String(effectivePort));
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore" });
    child.unref();
    console.log(`host starting (detached, pid ${child.pid}). Use 'gemmapod list' to check.`);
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
    console.log(`resumed ${resumed.length} pod(s): ${resumed.join(", ")}`);
  }
  console.log(`host running at http://localhost:${host.port()}. Ctrl-C to stop.`);
  await new Promise<void>(() => {});
}
