import { findLiveSupervisor } from "../lib/discovery.js";
import { spawn } from "node:child_process";

export interface StartOptions {
  detach?: boolean;
  resume?: boolean;
  headless?: boolean;
  uiDir?: string;
  port?: number;
}

function envPort(): number | undefined {
  const raw = process.env.GEMMAPOD_PORT;
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

export async function startCommand(opts: StartOptions): Promise<void> {
  const existing = await findLiveSupervisor();
  if (existing) {
    console.log(`supervisor already running at http://localhost:${existing.port} (pid ${existing.pid})`);
    return;
  }
  const { Supervisor } = await import("@gemmapod/origin/supervisor");
  const effectivePort = opts.port ?? envPort();
  if (opts.detach) {
    const args = [process.argv[1]!, "start"];
    if (opts.resume) args.push("--resume");
    if (opts.headless) args.push("--headless");
    if (effectivePort) args.push("--port", String(effectivePort));
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore" });
    child.unref();
    console.log(`supervisor starting (detached, pid ${child.pid}). Use 'gemmapod list' to check.`);
    return;
  }
  const supervisor = new Supervisor({ headless: opts.headless, uiDir: opts.uiDir, port: effectivePort });
  await supervisor.start();
  if (opts.resume) {
    const resumed = await supervisor.resumeFromStateFile();
    console.log(`resumed ${resumed.length} pod(s): ${resumed.join(", ")}`);
  }
  console.log(`supervisor running at http://localhost:${supervisor.port()}. Ctrl-C to stop.`);
  await new Promise<void>(() => {});
}
